const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = { new: 'Новая', in_work: 'В работе', confirmed: 'Подтверждена', done: 'Завершена', cancelled: 'Отменена' };
const KIND = { booking: 'Бронирование', tour: 'Вопрос по туру', callback: 'Звонок' };
let key = sessionStorage.getItem('mer_admin') || '';

function toast(text) {
  $('#toast').textContent = text;
  $('#toast').classList.add('show');
  setTimeout(() => $('#toast').classList.remove('show'), 2200);
}

async function api(path, body) {
  const res = await fetch('/api/admin/' + path, { method: body ? 'POST' : 'GET', headers: { 'X-Admin-Key': key, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

async function load() {
  try {
    const list = await api('requests');
    sessionStorage.setItem('mer_admin', key);
    $('#login').hidden = true;
    $('#list').hidden = false;
    $('#count').textContent = `(${list.length})`;
    $('#rows').innerHTML = list.map(r => {
      const d = r.details;
      const details = r.kind === 'booking'
        ? `Вылет ${esc(d.date)}, ${esc(d.from)}, ночей: ${d.nights}<br>${d.tourists.map(t => `${esc(t.name)} (${esc(t.birth)})`).join('<br>')}<br>${esc(d.pay)}`
        : esc(r.comment) || '—';
      return `<tr><td><b>${esc(r.no)}</b><br><small>${esc(r.created_at.replace('T', ' '))}</small></td>
        <td>${KIND[r.kind]}<br>${esc(r.tour_title)}</td>
        <td>${esc(r.name)}<br>${esc(r.phone)}<br>${esc(r.email)}</td><td>${details}</td>
        <td>${r.total ? r.total.toLocaleString('ru-RU') + ' ₽' : '—'}</td>
        <td><select data-no="${esc(r.no)}">${Object.entries(STATUS).map(([v, l]) => `<option value="${v}" ${v === r.status ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`;
    }).join('') || '<tr><td colspan="6">Заявок пока нет.</td></tr>';
  } catch (e) {
    toast(e.message);
  }
}

$('#login').addEventListener('submit', e => { e.preventDefault(); key = e.target.elements.key.value.trim(); load(); });
$('#reload').addEventListener('click', load);
$('#rows').addEventListener('change', async e => {
  try {
    await api('status', { no: e.target.dataset.no, status: e.target.value });
    toast('Статус сохранён');
  } catch (err) {
    toast(err.message);
  }
});
if (key) load();
