const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('mer_' + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem('mer_' + k, JSON.stringify(v)); }
};
const state = {
  fav: store.get('fav', []),
  cmp: store.get('cmp', []),
  mine: store.get('mine', []),   // номера и токены своих заявок
  bookings: [],                  // сами заявки приходят с сервера
  search: { q: '', date: '', nights: 7, adults: 2 },
  filters: { types: [], country: '', meals: '', stars: 0, max: Infinity, sort: 'popular', hot: false },
  shown: 12,
  quiz: { step: 0, answers: {} },
  draft: null
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => Math.round(n).toLocaleString('ru-RU') + ' ₽';
const tour = id => TOURS.find(t => t.id === id);
const photo = (name, alt = '') => `<img class="ph" src="img/${name}.jpg" alt="${alt}">`;
const isoIn = days => { const d = new Date(); d.setDate(d.getDate() + days); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
const ruDate = iso => iso ? new Date(iso + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';
const plural = (n, a, b, c) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? b : c}`;
const opts = (list, sel) => list.map(([v, l]) => `<option value="${v}" ${String(v) === String(sel) ? 'selected' : ''}>${l}</option>`).join('');
const nightsList = [5, 7, 10, 14].map(n => [n, plural(n, 'ночь', 'ночи', 'ночей')]);

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2400);
}

async function api(path, body) {
  let res, data;
  try {
    res = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    data = await res.json();
  } catch {
    throw Object.assign(new Error('Нет связи с сервером'), { fields: {} });
  }
  if (!res.ok) throw Object.assign(new Error(data.error), { fields: data.fields || {} });
  return data;
}

const summaryRows = c => c.rows.map(([l, v]) => `<div class="line"><span>${l}</span><span>${money(v)}</span></div>`).join('') +
  (c.discount ? `<div class="line line--ok"><span>Скидка по промокоду</span><span>−${money(c.discount)}</span></div>` : '') +
  `<div class="line line--total"><span>Итого</span><span>${money(c.total)}</span></div>`;

let quoteSeq = 0;
async function showQuote() {
  const d = state.draft, box = $('#sum'), seq = ++quoteSeq;
  if (!d || !box) return;
  try {
    const q = await api('quote', { ...d, tour_id: d.id });
    if (seq !== quoteSeq) return;
    d.total = q.total;
    box.innerHTML = summaryRows(q);
  } catch (e) { box.textContent = e.message; }
}

async function loadBookings() {
  try {
    state.bookings = state.mine.length ? (await api('my', { items: state.mine })).reverse() : [];
  } catch (e) { toast(e.message); }
  badges();
}

function remember(res) {
  state.mine.push({ no: res.no, token: res.token });
  store.set('mine', state.mine);
}

const STATUS = { new: 'Заявка принята', in_work: 'В работе у менеджера', confirmed: 'Подтверждена', done: 'Завершена', cancelled: 'Отменена' };
const leadFields = `<label>Ваше имя<input name="name" autocomplete="name"><em></em></label>
  <label>Телефон<input name="phone" type="tel" placeholder="+7 900 000-00-00" autocomplete="tel"><em></em></label>`;

/* ---------- Карточки ---------- */
const card = (t, extra = '') => `
  <article class="card">
    <a href="#/tour/${t.id}" class="card__img">${photo(t.id, t.title)}${t.old ? `<span class="tag tag--hot">−${Math.round(100 - t.price / t.old * 100)}%</span>` : ''}<span class="tag tag--type">${TYPES[t.type]}</span></a>
    <button class="heart ${state.fav.includes(t.id) ? 'on' : ''}" data-action="fav" data-id="${t.id}" aria-label="В избранное">♥</button>
    <div class="card__body">
      <div class="muted">${t.country} · ${t.city}</div>
      <h3><a href="#/tour/${t.id}">${t.title}</a></h3>
      <div class="meta"><span class="stars">${'★'.repeat(t.stars)}</span><span>${MEALS[t.meals]}</span><span class="rating">${t.rating.toFixed(1)}</span></div>
      ${extra}
      <div class="card__foot">
        <div>${t.old ? `<s>${money(t.old)}</s> ` : ''}<strong>${money(t.price)}</strong><small>за 7 ночей / чел.</small></div>
        <button class="btn btn--ghost btn--sm ${state.cmp.includes(t.id) ? 'on' : ''}" data-action="cmp" data-id="${t.id}">${state.cmp.includes(t.id) ? '✓ Сравниваю' : 'Сравнить'}</button>
      </div>
    </div>
  </article>`;

const searchForm = () => `
  <form class="search" data-form="search">
    <label>Куда<input name="q" placeholder="Страна или курорт" value="${esc(state.search.q)}" list="places"></label>
    <datalist id="places">${[...new Set(TOURS.map(t => t.country))].map(c => `<option value="${c}">`).join('')}</datalist>
    <label>Вылет<input type="date" name="date" min="${isoIn(2)}" value="${state.search.date || isoIn(21)}"></label>
    <label>Ночей<select name="nights">${opts(nightsList, state.search.nights)}</select></label>
    <label>Взрослых<select name="adults">${opts([1, 2, 3, 4].map(n => [n, n]), state.search.adults)}</select></label>
    <button class="btn">Найти туры</button>
  </form>`;

/* ---------- Страницы ---------- */
const pages = {
  home() {
    return `
    <section class="hero">
      <div class="hero__art">${photo('hero')}</div>
      <div class="container hero__inner">
        <h1>Куда летим?</h1>
        <p>Туры по России и за границу из пяти городов. Цену видно сразу, бронь занимает три шага.</p>
        ${searchForm()}
      </div>
    </section>
    <section class="container section">
      <div class="head"><h2>Горящие предложения</h2><a href="#/tours" data-action="hot">Все скидки →</a></div>
      <div class="grid">${TOURS.filter(t => t.old).slice(0, 3).map(t => card(t)).join('')}</div>
    </section>
    <section class="container section">
      <h2>Какой отдых вам нужен?</h2>
      <div class="types">${Object.entries(TYPES).map(([k, v]) => `<button class="type" data-action="type" data-type="${k}">${photo('type-' + k)}<b>${v}</b><small>${plural(TOURS.filter(t => t.type === k).length, 'тур', 'тура', 'туров')}</small></button>`).join('')}</div>
    </section>
    <section class="band">
      <div class="container split">
        ${photo('about', 'Туристы на горной тропе')}
        <div>
          <h2>Что вы получаете</h2>
          <dl>
            <dt>Полная цена до брони</dt><dd>Калькулятор учитывает детей, номер и дополнительные услуги.</dd>
            <dt>Подбор по вашим ответам</dt><dd>Четыре вопроса, и на выходе три тура.</dd>
            <dt>Поездки под рукой</dt><dd>Туристы, даты и отмена в разделе «Мои поездки».</dd>
          </dl>
        </div>
      </div>
    </section>
    <section class="container section">
      <h2>Отзывы путешественников</h2>
      <div class="grid">${REVIEWS.map(([n, t]) => `<blockquote class="quote"><div class="stars">★★★★★</div><p>${t}</p><footer>${n}</footer></blockquote>`).join('')}</div>
      <div class="cta"><div><h2>Не знаете, куда поехать?</h2><p>Ответьте на четыре вопроса.</p></div><a class="btn" href="#/quiz">Подобрать тур</a></div>
    </section>`;
  },

  tours() {
    const f = state.filters, [low, high] = priceRange(), max = Math.min(f.max, high);
    return `
    <div class="container section">
      <h1>Каталог туров</h1>
      ${searchForm()}
      <div class="layout">
        <aside class="filters">
          <h3>Фильтры</h3>
          <fieldset><legend>Тип отдыха</legend>${Object.entries(TYPES).map(([k, v]) => `<label class="check"><input type="checkbox" data-filter="types" value="${k}" ${f.types.includes(k) ? 'checked' : ''}>${v}</label>`).join('')}</fieldset>
          <label>Страна<select data-filter="country">${opts([['', 'Все страны'], ...[...new Set(TOURS.map(t => t.country))].sort((a, b) => a.localeCompare(b, 'ru')).map(c => [c, c])], f.country)}</select></label>
          <label>Питание<select data-filter="meals">${opts([['', 'Любое'], ...Object.entries(MEALS)], f.meals)}</select></label>
          <label>Отель<select data-filter="stars">${opts([[0, 'Любой'], [4, 'от 4★'], [5, '5★']], f.stars)}</select></label>
          <label>Цена до: <b id="maxOut">${money(max)}</b><input type="range" data-filter="max" min="${low}" max="${high}" step="5000" value="${max}"></label>
          <label class="check"><input type="checkbox" data-filter="hot" ${f.hot ? 'checked' : ''}>Только со скидкой</label>
          <button class="btn btn--ghost btn--sm" data-action="reset">Сбросить всё</button>
        </aside>
        <div>
          <div class="toolbar"><span id="found"></span><label>Сортировка<select data-filter="sort">${opts([['popular', 'По рейтингу'], ['cheap', 'Сначала дешёвые'], ['expensive', 'Сначала дорогие']], f.sort)}</select></label></div>
          <div id="results" class="grid grid--2"></div>
        </div>
      </div>
    </div>`;
  },

  tour(id) {
    const t = tour(id);
    if (!t) return pages.missing();
    // При возврате из бронирования на тот же тур введённые данные сохраняются.
    const d = state.draft = state.draft?.id === id ? state.draft : { id, date: state.search.date || isoIn(21), from: CITIES[0], nights: +state.search.nights, adults: +state.search.adults, children: 0, room: 'std', extras: [], promo: '' };
    return `
    <div class="container section">
      <a href="#/tours" class="back">← К каталогу</a>
      <div class="detail__hero">${photo(t.id, t.title)}<div><span class="tag tag--type">${TYPES[t.type]}</span><h1>${t.title}</h1><p>${t.country}, ${t.city} · <span class="stars">${'★'.repeat(t.stars)}</span> · оценка ${t.rating.toFixed(1)}</p></div></div>
      <div class="layout layout--detail">
        <div>
          <p class="lead">${t.text}</p>
          ${t.about.split('\n\n').map(p => `<p class="about">${p}</p>`).join('')}
          <p><button class="btn btn--ghost btn--sm ${state.fav.includes(t.id) ? 'on' : ''}" data-action="fav" data-id="${t.id}">♥ ${state.fav.includes(t.id) ? 'В избранном' : 'В избранное'}</button>
          <button class="btn btn--ghost btn--sm ${state.cmp.includes(t.id) ? 'on' : ''}" data-action="cmp" data-id="${t.id}">${state.cmp.includes(t.id) ? '✓ Сравниваю' : 'Сравнить'}</button></p>
          <div class="facts"><div><small>Отель</small><b>${t.hotel}</b></div><div><small>Питание</small><b>${MEALS[t.meals]}</b></div><div><small>Перелёт из Москвы</small><b>${t.flight}</b></div></div>
          <div class="tabs">
            <button class="on" data-action="tab" data-tab="program">Программа</button>
            <button data-action="tab" data-tab="included">Что включено</button>
            <button data-action="tab" data-tab="reviews">Отзывы</button>
          </div>
          <div data-panel="program"><ol class="timeline">${t.program.map((p, i) => `<li><small>День ${i + 1}</small>${p}</li>`).join('')}</ol></div>
          <div data-panel="included" hidden><ul class="ticks"><li>Перелёт туда и обратно</li><li>Проживание в отеле ${t.hotel}</li><li>Питание: ${MEALS[t.meals].toLowerCase()}</li><li>Групповой трансфер и базовая страховка</li></ul><p class="muted">Не входит: виза, личные расходы, дополнительные услуги.</p></div>
          <div data-panel="reviews" hidden>${REVIEWS.map(([n, x]) => `<blockquote class="quote"><p>${x}</p><footer>${n}</footer></blockquote>`).join('')}</div>
        </div>
        <aside class="booking-box">
          <h3>Расчёт поездки</h3>
          <form data-form="calc">
            <label>Город вылета<select name="from">${opts(CITIES.map(c => [c, c]), d.from)}</select></label>
            <div class="two"><label>Дата<input type="date" name="date" min="${isoIn(2)}" value="${d.date}"></label><label>Ночей<select name="nights">${opts(nightsList, d.nights)}</select></label></div>
            <div class="two"><label>Взрослых<select name="adults">${opts([1, 2, 3, 4].map(n => [n, n]), d.adults)}</select></label><label>Детей<select name="children">${opts([0, 1, 2, 3].map(n => [n, n]), d.children)}</select></label></div>
            <label>Номер<select name="room">${opts(Object.entries(ROOMS).map(([k, v]) => [k, v[0]]), d.room)}</select></label>
            ${Object.entries(EXTRAS).map(([k, [n, p, per]]) => `<label class="check"><input type="checkbox" name="extras" value="${k}" ${d.extras.includes(k) ? 'checked' : ''}>${n}<small>+${money(p)}${per === 'person' ? '/чел.' : ''}</small></label>`).join('')}
            <div id="sum">Считаем стоимость…</div>
            <button class="btn btn--wide">Забронировать</button>
          </form>
          <details class="lead-form"><summary>Есть вопросы? Оставьте заявку</summary>
            <form data-form="lead" novalidate>${leadFields}
              <label>Вопрос<textarea name="comment" rows="3" placeholder="Что уточнить по туру?"></textarea></label>
              <button class="btn btn--ghost">Отправить заявку</button></form></details>
        </aside>
      </div>
    </div>`;
  },

  quiz() {
    const qs = [
      ['type', 'Какой отдых вам ближе?', [...Object.entries(TYPES), ['any', 'Пока не знаю']]],
      ['budget', 'Бюджет на человека?', [[60000, 'до 60 000 ₽'], [100000, 'до 100 000 ₽'], [150000, 'до 150 000 ₽'], [1000000, 'без ограничений']]],
      ['meals', 'Питание?', [['ai', 'Всё включено'], ['hb', 'Полупансион'], ['bb', 'Только завтраки'], ['any', 'Не важно']]],
      ['where', 'Куда хочется?', [['ru', 'По России'], ['abroad', 'За границу'], ['any', 'Не важно']]]
    ];
    const { step, answers: a } = state.quiz;
    if (step < qs.length) {
      const [key, title, list] = qs[step];
      return `<div class="container section narrow"><h1>Подбор тура</h1>
        <div class="progress"><i style="width:${step / qs.length * 100}%"></i></div>
        <p class="muted">Вопрос ${step + 1} из ${qs.length}</p><h2>${title}</h2>
        <div class="answers">${list.map(([v, l]) => `<button data-action="answer" data-key="${key}" data-value="${v}">${l}</button>`).join('')}</div>
        ${step ? '<button class="btn btn--ghost btn--sm" data-action="quizback">← Назад</button>' : ''}</div>`;
    }
    // Тип отдыха и «куда» — обязательные условия, бюджет и питание влияют на порядок.
    const fits = TOURS.filter(t => (a.type === 'any' || t.type === a.type) && (a.where === 'any' || (a.where === 'ru') === (t.country === 'Россия')));
    const pool = fits.length ? fits : TOURS.filter(t => a.type === 'any' || t.type === a.type);
    const score = t => (t.price <= +a.budget ? 3 : 0) + (a.meals === 'any' || t.meals === a.meals ? 2 : 0);
    const best = [...pool].sort((x, y) => score(y) - score(x) || y.rating - x.rating).slice(0, 3);
    const note = !fits.length ? 'Таких туров в этом направлении нет, поэтому показываем варианты без ограничения по стране.'
      : fits.length < 3 ? 'Под такие условия подходит меньше трёх туров.' : 'Чем выше процент, тем ближе тур к вашим ответам.';
    return `<div class="container section"><h1>Вам подойдут</h1><p class="muted">${note}</p>
      <div class="grid">${best.map(t => card(t, `<div class="match">Совпадение ${Math.round((score(t) + 5) / 10 * 100)}%</div>`)).join('')}</div>
      <button class="btn btn--ghost" data-action="requiz">Пройти заново</button></div>`;
  },

  favorites() {
    const list = TOURS.filter(t => state.fav.includes(t.id));
    return `<div class="container section"><h1>Избранное</h1>${list.length ? `<div class="grid">${list.map(t => card(t)).join('')}</div>` : empty('Пока пусто', 'Нажмите ♥ на карточке тура, чтобы сохранить его.')}</div>`;
  },

  compare() {
    const list = state.cmp.map(tour);
    const rows = [['Страна', t => t.country], ['Тип', t => TYPES[t.type]], ['Отель', t => t.hotel], ['Звёзды', t => '★'.repeat(t.stars)], ['Питание', t => MEALS[t.meals]], ['Перелёт', t => t.flight], ['Рейтинг', t => t.rating], ['Цена за 7 ночей', t => `<b>${money(t.price)}</b>`]];
    return `<div class="container section"><h1>Сравнение туров</h1>${list.length ? `<div class="table-wrap"><table class="compare">
      <tr><th></th>${list.map(t => `<th>${photo(t.id, t.title)}<a href="#/tour/${t.id}">${t.title}</a><button class="link" data-action="cmp" data-id="${t.id}">Убрать</button></th>`).join('')}</tr>
      ${rows.map(([l, fn]) => `<tr><td>${l}</td>${list.map(t => `<td>${fn(t)}</td>`).join('')}</tr>`).join('')}</table></div>` : empty('Нечего сравнивать', 'Добавьте до трёх туров кнопкой «Сравнить».')}</div>`;
  },

  booking() {
    const d = state.draft;
    if (!d) return `<div class="container section">${empty('Сначала выберите тур', 'Откройте тур и нажмите «Забронировать».')}</div>`;
    const t = tour(d.id), step = d.step || 1;
    const bar = `<ol class="steps">${['Туристы', 'Контакты', 'Подтверждение'].map((s, i) => `<li class="${i + 1 === step ? 'on' : i + 1 < step ? 'done' : ''}"><span>${i + 1}</span>${s}</li>`).join('')}</ol>`;
    let body;
    if (step === 1) {
      const n = d.adults + d.children;
      body = `<form data-form="tourists" novalidate><h2>Данные туристов</h2>${Array.from({ length: n }, (_, i) => `
        <fieldset><legend>Турист ${i + 1} · ${i < d.adults ? 'взрослый' : 'ребёнок'}</legend><div class="two">
          <label>Имя и фамилия латиницей<input name="name${i}" placeholder="IVAN IVANOV" value="${esc(d.tourists?.[i]?.name)}"><em></em></label>
          <label>Дата рождения<input type="date" name="birth${i}" max="${isoIn(0)}" value="${esc(d.tourists?.[i]?.birth)}"><em></em></label></div></fieldset>`).join('')}
        <button class="btn">Далее</button></form>`;
    } else if (step === 2) {
      const c = d.contact || {};
      body = `<form data-form="contact" novalidate><h2>Контакты и оплата</h2>
        <label>Ваше имя<input name="name" value="${esc(c.name)}"><em></em></label>
        <div class="two"><label>Телефон<input name="phone" type="tel" placeholder="+7 900 000-00-00" value="${esc(c.phone)}"><em></em></label>
        <label>Email<input name="email" type="email" placeholder="you@example.com" value="${esc(c.email)}"><em></em></label></div>
        <fieldset><legend>Способ оплаты (демо, деньги не списываются)</legend>${['Картой онлайн', 'Переводом по СБП', 'В офисе агентства'].map((p, i) => `<label class="check"><input type="radio" name="pay" value="${p}" ${(c.pay ? c.pay === p : !i) ? 'checked' : ''}>${p}</label>`).join('')}</fieldset>
        <label class="check"><input type="checkbox" name="agree" ${c.pay ? 'checked' : ''}>Согласен на обработку данных<em></em></label>
        <button type="button" class="btn btn--ghost" data-action="step" data-step="1">Назад</button> <button class="btn">Далее</button></form>`;
    } else {
      body = `<h2>Проверьте заявку</h2>
        <div class="review"><p><b>${t.title}</b>, ${t.country}<br>Вылет ${ruDate(d.date)} из города ${d.from} · ${plural(d.nights, 'ночь', 'ночи', 'ночей')} · ${ROOMS[d.room][0]}</p>
        <p>${d.tourists.map(x => `${esc(x.name)} (${ruDate(x.birth)})`).join('<br>')}</p>
        <p>${esc(d.contact.name)} · ${esc(d.contact.phone)} · ${esc(d.contact.email)}<br>${d.contact.pay}</p></div>
        <form data-form="promo" class="promo"><input name="code" placeholder="Промокод, например MERIDIAN10" value="${esc(d.promo)}"><button class="btn btn--ghost">Применить</button></form>
        <div id="sum">Считаем стоимость…</div>
        <button class="btn btn--ghost" data-action="step" data-step="2">Назад</button> <button class="btn" data-action="confirm">Подтвердить бронирование</button>`;
    }
    return `<div class="container section narrow"><a href="#/tour/${d.id}" class="back">← ${t.title}</a><h1>Бронирование</h1>${bar}<div class="panel">${body}</div></div>`;
  },

  success(no) {
    const b = state.bookings.find(x => x.no === no);
    if (!b) return `<div class="container section">${empty('Заявка не найдена', 'Проверьте раздел «Мои поездки».')}</div>`;
    return `<div class="container section narrow center"><div class="ok">✓</div><h1>Заявка отправлена!</h1>
      <p>Номер <b>${b.no}</b>. «${b.tour_title}», вылет ${ruDate(b.details.date)}.</p><p class="muted">Менеджер увидит её в своём кабинете. Оплата на этом сайте не проводится.</p>
      <a class="btn" href="#/bookings">Мои поездки</a> <a class="btn btn--ghost" href="#/">На главную</a></div>`;
  },

  bookings() {
    return `<div class="container section"><h1>Мои поездки и заявки</h1>${state.bookings.length ? state.bookings.map(b => {
      const t = b.tour_id && tour(b.tour_id), d = b.details, off = b.status === 'cancelled';
      return `<article class="trip ${off ? 'trip--off' : ''}">${t ? photo(t.id, t.title) : photo('about')}<div>
        <span class="status">${STATUS[b.status]}</span><h3>${t ? t.title : 'Заказ звонка'}</h3>
        <p class="muted">${b.no} · ${b.kind === 'booking' ? `${ruDate(d.date)} · ${plural(d.nights, 'ночь', 'ночи', 'ночей')} · ${plural(d.tourists.length, 'турист', 'туриста', 'туристов')}` : 'заявка от ' + ruDate(b.created_at.slice(0, 10))}</p>
        ${b.kind === 'booking' ? `<details><summary>Подробности</summary><p>Вылет: ${d.from}. Номер: ${ROOMS[d.room][0]}.<br>Туристы: ${d.tourists.map(x => esc(x.name)).join(', ')}<br>Оплата: ${d.pay}</p></details>` : `<p>${esc(b.comment)}</p>`}</div>
        <div class="trip__side"><strong>${b.total ? money(b.total) : ''}</strong>${off || b.status === 'done' ? '' : `<button class="btn btn--ghost btn--sm" data-action="ask-cancel" data-no="${b.no}">Отменить</button>`}</div></article>`;
    }).join('') : empty('Поездок пока нет', 'Оформленные заявки появятся здесь.')}</div>`;
  },

  contacts() {
    return `<div class="container section"><h1>Контакты</h1><div class="layout layout--half">
      <form class="panel" data-form="callback" novalidate><h2>Заказать звонок</h2>
        ${leadFields}
        <label>Комментарий<textarea name="comment" rows="3" placeholder="Куда и когда хотите поехать?"></textarea></label>
        <button class="btn">Отправить</button></form>
      <div><h2>Частые вопросы</h2>${FAQ.map(([q, a]) => `<details class="faq"><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></div></div>`;
  },

  missing() { return `<div class="container section">${empty('Страница не найдена', 'Проверьте адрес или вернитесь в каталог.')}</div>`; }
};

function empty(title, text) {
  return `<div class="empty"><h3>${title}</h3><p>${text}</p><a class="btn" href="#/tours">К турам</a></div>`;
}

/* ---------- Отрисовка ---------- */
function renderResults() {
  const box = $('#results');
  if (!box) return;
  const f = state.filters, q = state.search.q.trim().toLowerCase();
  const list = TOURS.filter(t =>
    (!q || `${t.country} ${t.city} ${t.title}`.toLowerCase().includes(q)) &&
    (!f.types.length || f.types.includes(t.type)) && (!f.country || t.country === f.country) && (!f.meals || t.meals === f.meals) &&
    t.stars >= f.stars && t.price <= f.max && (!f.hot || t.old))
    .sort((a, b) => f.sort === 'cheap' ? a.price - b.price : f.sort === 'expensive' ? b.price - a.price : b.rating - a.rating);
  $('#found').textContent = `Найдено: ${plural(list.length, 'тур', 'тура', 'туров')}`;
  box.innerHTML = list.length ? list.slice(0, state.shown).map(t => card(t)).join('') + (list.length > state.shown ? `<button class="btn btn--ghost more" data-action="more">Показать ещё (${list.length - state.shown})</button>` : '') : `<div class="empty"><h3>Ничего не нашлось</h3><p>Смягчите фильтры или измените направление.</p><button class="btn" data-action="reset">Сбросить фильтры</button></div>`;
}

function badges() {
  $('#favCount').textContent = state.fav.length || '';
  $('#cmpCount').textContent = state.cmp.length || '';
  $('#bkCount').textContent = state.bookings.filter(b => !['cancelled', 'done'].includes(b.status)).length || '';
}

function render(keepScroll) {
  const [name = '', param] = location.hash.replace(/^#\//, '').split('/');
  const page = name || 'home';
  app.innerHTML = (pages[page] || pages.missing)(param);
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === page));
  $('#nav').classList.remove('open');
  renderResults();
  showQuote();
  badges();
  if (!keepScroll) window.scrollTo(0, 0);
}

function toggle(key, id, limit) {
  const list = state[key], i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
  else if (limit && list.length >= limit) return toast(`Можно сравнить не больше ${limit} туров`);
  else list.push(id);
  store.set(key, list);
  toast(i >= 0 ? 'Убрано' : key === 'fav' ? 'Добавлено в избранное' : 'Добавлено к сравнению');
  if (location.hash.startsWith('#/tours')) { renderResults(); badges(); } else render(true);
}

const closeModal = () => { $('#modal').hidden = true; };

const actions = {
  menu: () => $('#nav').classList.toggle('open'),
  theme: () => { const dark = document.documentElement.classList.toggle('dark'); store.set('dark', dark); },
  fav: el => toggle('fav', el.dataset.id),
  cmp: el => toggle('cmp', el.dataset.id, 3),
  type: el => { resetFilters(); state.filters.types = [el.dataset.type]; location.hash = '#/tours'; },
  hot: () => { resetFilters(); state.filters.hot = true; },
  more: () => { state.shown += 12; renderResults(); },
  reset: () => { resetFilters(); state.search.q = ''; render(true); },
  tab: el => {
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b === el));
    document.querySelectorAll('[data-panel]').forEach(p => p.hidden = p.dataset.panel !== el.dataset.tab);
  },
  answer: el => { state.quiz.answers[el.dataset.key] = el.dataset.value; state.quiz.step++; render(); },
  quizback: () => { state.quiz.step--; render(); },
  requiz: () => { state.quiz = { step: 0, answers: {} }; render(); },
  step: el => { state.draft.step = +el.dataset.step; render(); },
  confirm: async el => {
    const d = state.draft;
    el.disabled = true;   // защита от двойной отправки
    try {
      const res = await api('requests', { kind: 'booking', tour_id: d.id, ...d, ...d.contact, agree: true, tourists: d.tourists });
      remember(res);
      await loadBookings();
      state.draft = null;
      location.hash = '#/success/' + res.no;
    } catch (e) { el.disabled = false; toast(e.message); }
  },
  'ask-cancel': el => {
    const m = $('#modal');
    m.innerHTML = `<div class="modal__box" role="dialog" aria-modal="true"><h3>Отменить поездку ${el.dataset.no}?</h3><p>Заявка получит статус «Отменена».</p>
      <button class="btn btn--ghost" data-action="close">Оставить</button> <button class="btn" data-action="cancel" data-no="${el.dataset.no}">Да, отменить</button></div>`;
    m.hidden = false;
  },
  close: closeModal,
  cancel: async el => {
    const item = state.mine.find(m => m.no === el.dataset.no);
    closeModal();
    try {
      await api('cancel', item);
      await loadBookings();
      render(true);
      toast('Заявка отменена');
    } catch (e) { toast(e.message); }
  }
};

function resetFilters() { state.filters = { types: [], country: '', meals: '', stars: 0, max: Infinity, sort: 'popular', hot: false }; state.shown = 12; }

// Границы ползунка цены берутся из базы туров.
const priceRange = () => [Math.floor(Math.min(...TOURS.map(t => t.price)) / 5000) * 5000, Math.ceil(Math.max(...TOURS.map(t => t.price)) / 5000) * 5000];

/* ---------- Проверка форм ---------- */
function check(form, rules) {
  let ok = true;
  for (const [name, test, message] of rules) {
    const input = form.elements[name];
    const valid = test(input.type === 'checkbox' ? input.checked : input.value.trim());
    const em = input.closest('label').querySelector('em');
    em.textContent = valid ? '' : message;
    input.classList.toggle('bad', !valid);
    ok = ok && valid;
  }
  if (!ok) toast('Проверьте поля формы');
  return ok;
}
const isName = v => v.length >= 2;
const isPhone = v => v.replace(/\D/g, '').length === 11;
const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

const forms = {
  search(f) {
    Object.assign(state.search, Object.fromEntries(new FormData(f)));
    if (location.hash.startsWith('#/tours')) renderResults(); else { resetFilters(); location.hash = '#/tours'; }
  },
  calc() {
    state.draft.step = 1;
    if (!state.draft.date || state.draft.date < isoIn(2)) return toast('Выберите дату вылета не раньше чем через 2 дня');
    location.hash = '#/booking';
  },
  tourists(f) {
    const d = state.draft, n = d.adults + d.children, rules = [];
    for (let i = 0; i < n; i++) {
      rules.push(['name' + i, v => /^[A-Za-z-]{2,}( [A-Za-z-]{2,})+$/.test(v), 'Имя и фамилия латиницей']);
      rules.push(['birth' + i, v => v && v <= (i < d.adults ? isoIn(0).replace(/^\d{4}/, y => y - 18) : isoIn(0)) && v > '1900-01-01', i < d.adults ? 'Взрослому должно быть 18+' : 'Укажите дату рождения']);
    }
    if (!check(f, rules)) return;
    d.tourists = Array.from({ length: n }, (_, i) => ({ name: f.elements['name' + i].value.trim().toUpperCase(), birth: f.elements['birth' + i].value }));
    d.step = 2; render();
  },
  contact(f) {
    if (!check(f, [['name', isName, 'Введите имя'], ['phone', isPhone, 'Нужно 11 цифр'], ['email', isEmail, 'Некорректный email'], ['agree', v => v, ' — требуется согласие']])) return;
    state.draft.contact = Object.fromEntries(new FormData(f));
    state.draft.step = 3; render();
  },
  async promo(f) {
    const d = state.draft, code = f.elements.code.value.trim().toUpperCase();
    try {
      const q = await api('quote', { ...d, tour_id: d.id, promo: code });
      d.promo = q.promo_ok ? code : '';
      render(true);
      toast(q.promo_ok ? 'Промокод применён' : 'Такого промокода нет');
    } catch (e) { toast(e.message); }
  },
  callback: f => sendLead(f, { kind: 'callback' }),
  lead: f => sendLead(f, { kind: 'tour', tour_id: state.draft.id })
};

async function sendLead(f, extra) {
  if (!check(f, [['name', isName, 'Введите имя'], ['phone', isPhone, 'Нужно 11 цифр']])) return;
  const button = f.querySelector('.btn');
  button.disabled = true;
  try {
    const res = await api('requests', { ...Object.fromEntries(new FormData(f)), ...extra });
    remember(res);
    await loadBookings();
    f.innerHTML = `<div class="center"><div class="ok">✓</div><h3>Заявка ${res.no} принята</h3><p class="muted">Менеджер свяжется с вами. Статус виден в разделе «Мои поездки».</p></div>`;
  } catch (e) {
    button.disabled = false;
    toast(e.message);
  }
}

document.addEventListener('click', e => {
  if (e.target.id === 'modal') return closeModal();
  const el = e.target.closest('[data-action]');
  if (el) actions[el.dataset.action](el);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
document.addEventListener('submit', e => { e.preventDefault(); forms[e.target.dataset.form](e.target); });
document.addEventListener('input', e => {
  const key = e.target.dataset.filter;
  if (key) {
    const f = state.filters;
    if (key === 'types') f.types = [...document.querySelectorAll('[data-filter=types]:checked')].map(x => x.value);
    else if (key === 'hot') f.hot = e.target.checked;
    else f[key] = key === 'max' || key === 'stars' ? +e.target.value : e.target.value;
    if (key === 'max') $('#maxOut').textContent = money(f.max);
    state.shown = 12;
    renderResults();
  }
  const form = e.target.closest('[data-form=calc]');
  if (form) {
    const data = new FormData(form), d = state.draft;
    Object.assign(d, { from: data.get('from'), date: data.get('date'), nights: +data.get('nights'), adults: +data.get('adults'), children: +data.get('children'), room: data.get('room'), extras: data.getAll('extras'), step: 1 });
    showQuote();
  }
});

window.addEventListener('hashchange', async () => {
  if (location.hash === '#/bookings') await loadBookings();   // свежие статусы
  render();
});
if (store.get('dark', false)) document.documentElement.classList.add('dark');
(async () => {
  try {
    TOURS = await api('tours');
  } catch {
    app.innerHTML = '<div class="container section"><div class="empty"><h3>Сервер не запущен</h3><p>Запустите start.bat и откройте http://127.0.0.1:8765/</p></div></div>';
    return;
  }
  state.fav = state.fav.filter(tour);
  state.cmp = state.cmp.filter(tour);
  await loadBookings();
  render();
})();
