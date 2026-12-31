# Backend Tokens from Itsterk

Backend добавляет серверную проверку платежей, баланс, заявки на API-ключи и email уведомления.

## Запуск

1. Установи Node.js 20 или новее.
2. Скопируй `.env.example` в `.env`.
3. Заполни секреты YooKassa и Brevo.
4. Запусти:

```bash
npm start
```

Открой `http://localhost:3000`.

## Маршруты

- `GET /api/health` — проверка сервера.
- `POST /api/payments` — создание платежа.
- `GET /api/payments/:id/status` — статус платежа и баланс.
- `POST /api/payments/webhook` — webhook от YooKassa.
- `POST /api/key-requests` — заявка на ключ, серверная проверка и списание баланса.

## Оплата

Без `YOOKASSA_SHOP_ID` и `YOOKASSA_SECRET_KEY` сервер не начисляет токены и возвращает тестовую ссылку со статусом `pending`. Это сделано специально: нажатие кнопки нельзя считать оплатой.

В YooKassa нужно указать webhook:

```text
https://твой-домен.ru/api/payments/webhook
```

Событие: `payment.succeeded`.

## Почта

Для уведомлений на `xtiniqq@gmail.com` заполни `BREVO_API_KEY` и `MAIL_FROM_EMAIL`. Без них заявки выводятся в консоль сервера, но письмо не отправляется.

API-ключи клиентов намеренно не генерируются автоматически. После получения заявки ты проверяешь её и отправляешь ключ клиенту вручную.
