"""Сервер турагентства: статика, база туров и заявки. Только стандартная библиотека Python."""
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
from contextlib import closing
from datetime import date, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get('TRAVEL_DB', ROOT / 'data' / 'agency.db'))
KEY_FILE = ROOT / 'data' / 'admin_key.txt'
PORT = int(os.environ.get('PORT', 8765))

CITIES = ['Москва', 'Санкт-Петербург', 'Казань', 'Екатеринбург', 'Новосибирск']
NIGHTS = [5, 7, 10, 14]
ROOMS = {'std': ['Стандарт', 1], 'sea': ['Улучшенный с видом', 1.15], 'suite': ['Люкс', 1.4]}
EXTRAS = {'insurance': ['Расширенная страховка', 2900, 'person'],
          'transfer': ['Индивидуальный трансфер', 4500, 'order'],
          'excursion': ['Пакет экскурсий', 8900, 'person']}
PROMOS = {'MERIDIAN10': 0.10, 'SUN5': 0.05}
PAYMENTS = ['Картой онлайн', 'Переводом по СБП', 'В офисе агентства']
STATUSES = ['new', 'in_work', 'confirmed', 'done', 'cancelled']


class ApiError(Exception):
    def __init__(self, message, code=400, fields=None):
        super().__init__(message)
        self.code, self.fields = code, fields or {}


def connect():
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    return con


def init_db():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect()) as con, con:
        con.executescript('''
            CREATE TABLE IF NOT EXISTS tours (
                id TEXT PRIMARY KEY, title TEXT, country TEXT, city TEXT, type TEXT, stars INTEGER,
                meals TEXT, price INTEGER, old_price INTEGER, rating REAL, hotel TEXT, flight TEXT,
                summary TEXT, about TEXT, program TEXT);
            CREATE TABLE IF NOT EXISTS requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT, no TEXT UNIQUE, token TEXT, kind TEXT,
                tour_id TEXT REFERENCES tours(id), name TEXT, phone TEXT, email TEXT, comment TEXT,
                details TEXT, total INTEGER, status TEXT, created_at TEXT);
        ''')
        # Начальные туры добавляются один раз: правки в базе не перезаписываются.
        for t in json.loads((ROOT / 'data' / 'tours.json').read_text('utf-8')):
            t = {**t, 'program': json.dumps(t['program'], ensure_ascii=False)}
            con.execute(f"INSERT OR IGNORE INTO tours ({','.join(t)}) VALUES ({','.join(':' + k for k in t)})", t)


def tour_dict(row):
    t = dict(row)
    t['program'] = json.loads(t['program'])
    t['old'] = t.pop('old_price')
    t['text'] = t.pop('summary')
    return t


def get_tour(con, tour_id):
    row = con.execute('SELECT * FROM tours WHERE id = ?', (str(tour_id),)).fetchone()
    if not row:
        raise ApiError('Тур не найден', 404)
    return tour_dict(row)


def clean(value, limit=200):
    return str(value or '').strip()[:limit]


def integer(data, key, allowed):
    try:
        value = int(data.get(key))
    except (TypeError, ValueError):
        value = None
    if value not in allowed:
        raise ApiError(f'Неверное значение поля {key}')
    return value


def trip_params(data):
    room, extras = data.get('room', 'std'), data.get('extras') or []
    if room not in ROOMS or not isinstance(extras, list) or any(e not in EXTRAS for e in extras):
        raise ApiError('Неверные параметры поездки')
    return {'nights': integer(data, 'nights', NIGHTS), 'adults': integer(data, 'adults', range(1, 5)),
            'children': integer(data, 'children', range(0, 4)), 'room': room,
            'extras': sorted(set(extras)), 'promo': clean(data.get('promo'), 20).upper()}


def quote(tour, p):
    """Единственное место расчёта цены: клиент только показывает результат."""
    per_adult = tour['price'] * p['nights'] / 7 * ROOMS[p['room']][1]
    rows = [[f"Взрослые × {p['adults']}", round(per_adult * p['adults'])]]
    if p['children']:
        rows.append([f"Дети × {p['children']} (−35%)", round(per_adult * 0.65 * p['children'])])
    for key in p['extras']:
        name, price, per = EXTRAS[key]
        rows.append([name, price * (p['adults'] + p['children']) if per == 'person' else price])
    subtotal = sum(v for _, v in rows)
    discount = round(subtotal * PROMOS.get(p['promo'], 0))
    return {'rows': rows, 'discount': discount, 'total': subtotal - discount, 'promo_ok': p['promo'] in PROMOS}


def check_contact(data, need_email=False):
    name, phone, email = clean(data.get('name'), 80), clean(data.get('phone'), 30), clean(data.get('email'), 120)
    errors = {}
    if len(name) < 2:
        errors['name'] = 'Введите имя'
    if len(re.sub(r'\D', '', phone)) != 11:
        errors['phone'] = 'Нужно 11 цифр'
    if (need_email or email) and not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email):
        errors['email'] = 'Некорректный email'
    if errors:
        raise ApiError('Проверьте поля формы', fields=errors)
    return name, phone, email


def booking_details(data):
    p = trip_params(data)
    try:
        start = date.fromisoformat(str(data.get('date')))
    except ValueError:
        raise ApiError('Укажите дату вылета')
    if start < date.today() + timedelta(days=2):
        raise ApiError('Дата вылета — не раньше чем через 2 дня')
    if data.get('from') not in CITIES or data.get('pay') not in PAYMENTS:
        raise ApiError('Неверные параметры поездки')
    if data.get('agree') is not True:
        raise ApiError('Нужно согласие на обработку данных', fields={'agree': ' — требуется согласие'})
    people = data.get('tourists')
    if not isinstance(people, list) or len(people) != p['adults'] + p['children']:
        raise ApiError('Заполните данные всех туристов')
    today = date.today()
    adult_limit = today.replace(year=today.year - 18, day=min(today.day, 28))
    tourists = []
    for i, person in enumerate(people):
        person = person if isinstance(person, dict) else {}
        name = clean(person.get('name'), 80).upper()
        try:
            birth = date.fromisoformat(str(person.get('birth')))
        except ValueError:
            birth = None
        if not re.fullmatch(r'[A-Z-]{2,}( [A-Z-]{2,})+', name) or not birth or not date(1900, 1, 1) < birth <= today:
            raise ApiError(f'Проверьте данные туриста {i + 1}')
        if i < p['adults'] and birth > adult_limit:
            raise ApiError(f'Туристу {i + 1} должно быть 18 лет')
        tourists.append({'name': name, 'birth': birth.isoformat()})
    return {**p, 'date': start.isoformat(), 'from': data['from'], 'pay': data['pay'], 'tourists': tourists}


def create_request(data):
    kind = data.get('kind')
    if kind not in ('booking', 'tour', 'callback'):
        raise ApiError('Неизвестный тип заявки')
    with closing(connect()) as con, con:
        tour = get_tour(con, data.get('tour_id')) if kind != 'callback' else None
        name, phone, email = check_contact(data, need_email=kind == 'booking')
        details, total = {}, None
        if kind == 'booking':
            details = booking_details(data)
            total = quote(tour, details)['total']
        no, token = 'MR-' + secrets.token_hex(4).upper(), secrets.token_urlsafe(24)
        con.execute('INSERT INTO requests (no, token, kind, tour_id, name, phone, email, comment, details, total, status, created_at) '
                    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                    (no, token, kind, tour and tour['id'], name, phone, email, clean(data.get('comment'), 1000),
                     json.dumps(details, ensure_ascii=False), total, 'new', datetime.now().isoformat(timespec='seconds')))
    return {'no': no, 'token': token, 'total': total}


def request_dict(row):
    r = dict(row)
    r.pop('token')
    r['details'] = json.loads(r['details'])
    return r


SELECT = 'SELECT r.*, t.title AS tour_title FROM requests r LEFT JOIN tours t ON t.id = r.tour_id'


class Handler(BaseHTTPRequestHandler):
    admin_key = ''

    def log_message(self, fmt, *args):
        sys.stderr.write('%s %s\n' % (self.log_date_time_string(), fmt % args))

    def send(self, code, body, ctype='application/json; charset=utf-8'):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cache-Control', 'no-store' if ctype.startswith('application/json') else 'no-cache')
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        # Только JSON: чужая страница не сможет отправить заявку обычной формой.
        if not self.headers.get('Content-Type', '').startswith('application/json'):
            raise ApiError('Ожидается JSON', 415)
        length = int(self.headers.get('Content-Length') or 0)
        if not 0 < length <= 20000:
            raise ApiError('Неверный размер запроса', 413)
        try:
            data = json.loads(self.rfile.read(length))
        except ValueError:
            raise ApiError('Некорректный JSON')
        if not isinstance(data, dict):
            raise ApiError('Некорректный JSON')
        return data

    def require_admin(self):
        if not secrets.compare_digest(self.headers.get('X-Admin-Key', '').encode(), self.admin_key.encode()):
            raise ApiError('Неверный ключ менеджера', 401)

    def dispatch(self, method):
        path = urlparse(self.path).path
        try:
            if path.startswith('/api/'):
                self.send(200, self.api(method, path[5:].strip('/').split('/')))
            elif method == 'GET':
                self.static(path)
            else:
                raise ApiError('Не найдено', 404)
        except ApiError as e:
            self.send(e.code, {'error': str(e), 'fields': e.fields})
        except Exception as e:
            self.log_message('error: %r', e)
            self.send(500, {'error': 'Ошибка сервера'})

    def api(self, method, parts):
        route = (method, parts[0], len(parts))
        if route == ('GET', 'tours', 1):
            with closing(connect()) as con:
                return [tour_dict(r) for r in con.execute('SELECT * FROM tours')]
        if route == ('GET', 'tours', 2):
            with closing(connect()) as con:
                return get_tour(con, parts[1])
        if route == ('POST', 'quote', 1):
            data = self.body()
            with closing(connect()) as con:
                return quote(get_tour(con, data.get('tour_id')), trip_params(data))
        if route == ('POST', 'requests', 1):
            return create_request(self.body())
        if route == ('POST', 'my', 1):
            # Клиент видит только свои заявки: нужен номер вместе с секретным токеном.
            items = self.body().get('items')
            found = []
            with closing(connect()) as con:
                for item in (items if isinstance(items, list) else [])[:50]:
                    row = con.execute(SELECT + ' WHERE r.no = ? AND r.token = ?',
                                      (str(item.get('no')), str(item.get('token')))).fetchone()
                    if row:
                        found.append(request_dict(row))
            return found
        if route == ('POST', 'cancel', 1):
            data = self.body()
            with closing(connect()) as con, con:
                done = con.execute("UPDATE requests SET status = 'cancelled' WHERE no = ? AND token = ? AND status != 'done'",
                                   (str(data.get('no')), str(data.get('token')))).rowcount
            if not done:
                raise ApiError('Заявка не найдена', 404)
            return {'ok': True}
        if route == ('GET', 'admin', 2) and parts[1] == 'requests':
            self.require_admin()
            with closing(connect()) as con:
                return [request_dict(r) for r in con.execute(SELECT + ' ORDER BY r.id DESC')]
        if route == ('POST', 'admin', 2) and parts[1] == 'status':
            self.require_admin()
            data = self.body()
            if data.get('status') not in STATUSES:
                raise ApiError('Неизвестный статус')
            with closing(connect()) as con, con:
                done = con.execute('UPDATE requests SET status = ? WHERE no = ?', (data['status'], str(data.get('no')))).rowcount
            if not done:
                raise ApiError('Заявка не найдена', 404)
            return {'ok': True}
        raise ApiError('Не найдено', 404)

    def static(self, path):
        name = unquote(path).lstrip('/') or 'index.html'
        file = (ROOT / name).resolve()
        # Наружу отдаётся только сайт: база, ключ и исходный код сервера недоступны.
        public = file.is_relative_to(ROOT) and (file.relative_to(ROOT).as_posix() in ('index.html', 'admin.html')
                                                or file.relative_to(ROOT).parts[:1] in (('css',), ('js',), ('img',)))
        if not public or not file.is_file():
            raise ApiError('Не найдено', 404)
        ctype = mimetypes.guess_type(file.name)[0] or 'application/octet-stream'
        if file.suffix == '.js':
            ctype = 'text/javascript'
        if ctype.startswith('text/'):
            ctype += '; charset=utf-8'
        self.send(200, file.read_bytes(), ctype)

    def do_GET(self):
        self.dispatch('GET')

    def do_POST(self):
        self.dispatch('POST')


def load_key():
    if not KEY_FILE.exists():
        KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
        KEY_FILE.write_text(secrets.token_urlsafe(9), 'utf-8')
    return KEY_FILE.read_text('utf-8').strip()


if __name__ == '__main__':
    init_db()
    Handler.admin_key = load_key()
    server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    print(f'Сайт:     http://127.0.0.1:{PORT}/\nМенеджер: http://127.0.0.1:{PORT}/admin.html\nКлюч менеджера лежит в файле {KEY_FILE}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
