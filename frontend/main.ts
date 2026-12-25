import './style.css';

const button = document.querySelector('button')!;
const server = document.querySelector('#server')!;
const db = document.querySelector('#db')!;

async function checkHealth() {
  button.disabled = true;
  try {
    const response = await fetch('/health', { signal: AbortSignal.timeout(7000) });
    const data = await response.json();
    server.textContent = response.ok ? 'Работает' : 'Ошибка проверки';
    db.textContent = data.database === 'connected' ? 'Подключена'
      : data.database === 'unconfigured' ? 'Не настроена' : 'Недоступна';
  } catch {
    server.textContent = 'Нет ответа';
    db.textContent = 'Нет данных';
  } finally {
    button.disabled = false;
  }
}

button.addEventListener('click', checkHealth);
void checkHealth();
