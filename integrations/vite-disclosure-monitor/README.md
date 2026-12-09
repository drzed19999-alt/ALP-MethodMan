# Vite Integration Kit — Company Disclosures & Countdowns

Use this component in any **React + Vite** project to display company cards, live countdown timers (`DAYS / HOURS / MIN / SEC`), archive metadata, and full dossiers stored in ALP's database.

## 1. Add environment variable in your Vite project

Create or update `.env` in the root of your Vite app:

```env
VITE_ALP_PUBLIC_API=https://your-alp-panel-domain.com
# Optional: only required if you set PUBLIC_COMPANIES_API_KEY on ALP
# VITE_ALP_FEED_KEY=your-secret-feed-key
```

## 2. Copy these two files into your Vite project

Copy into e.g. `src/components/`:
- `DisclosureMonitor.jsx`
- `DisclosureMonitor.css`

## 3. Render in your Vite app (`src/App.jsx`)

```jsx
import DisclosureMonitor from './components/DisclosureMonitor';

export default function App() {
  return (
    <DisclosureMonitor
      brandName="SSUN"
      brandSubtitle="DISCLOSURE MONITOR"
    />
  );
}
```

## API Endpoints Provided by ALP

- `GET /api/public/companies` — returns `{ ok, stats, counts, items, serverTime }` (supports optional `?status=all|countdown|published`, `?q=`, `?sort=newest|oldest|views|size|ending_soon`).
- `GET /api/public/companies/:referenceId` — returns full dossier (`dossier_content`, `dossier_url`, etc.) and automatically increments `views_count`.
