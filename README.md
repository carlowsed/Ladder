# Ladder workspace

This dashboard is connected to the Ladder Flask app. It uses the existing
Flask session for authentication and the SQLite-backed `/api` routes for tasks;
task data is no longer saved in browser `localStorage`.

## Run with Flask

From the Ladder project root, start Flask:

```bash
python backend/web_app.py
```

In another terminal, start the React app:

```bash
npm run dev
```

Open the Vite URL (usually `http://127.0.0.1:5173`). Vite proxies `/api`
requests to Flask on port 5000 so login cookies and task requests use the
existing session.

To build the React app for the Flask server:

```bash
npm run build
python backend/web_app.py
```

The build is written to the project-root `dist` directory and is served by
Flask at `http://127.0.0.1:5000`.

Run the React application from the project root with `npm install`, `npm run dev`,
or `npm run build`. Its Vite config
uses the same Flask API proxy and writes production output to the project-root
`dist` directory.

## Flask API integration

The frontend uses these existing routes:

- `GET /api/me`, `POST /api/login`, `POST /api/signup`, `POST /api/logout`
- `GET /api/tasks`, `POST /api/tasks`
- `PATCH /api/tasks/:id`, `DELETE /api/tasks/:id`

The task service maps Flask's `deadline` field to the dashboard's `dueDate`
field and translates Flask's lowercase `pending`/`completed` status values to
the dashboard labels. New tasks require a deadline because the existing
database schema requires one.

## Main files

- `src/layouts/MainLayout.jsx` — workspace shell and navigation
- `src/services/taskService.js` — Flask session and task API client
- `src/styles/global.css` — dashboard styling and animations
- `src/layouts/AuthLayout.jsx` — sign-in and sign-up screen
- `vite.config.js` — local API proxy and build output configuration
