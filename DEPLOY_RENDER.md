# Konyhamemoria Render deploy

Ez kell ahhoz, hogy az iPhone app ne a laptopod `localhost` szerveret keresse, hanem egy rendes HTTPS backendhez kapcsolodjon.

## 1. Projekt felrakasa GitHubra

Render legegyszerubben GitHub repobol deployol.

1. Hozz letre egy privat GitHub repot.
2. Tedd fel a `D:\Apps\recept-app` mappa tartalmat.
3. A `node_modules`, `data`, `uploads`, `www`, `ios` mappat nem muszaj feltolteni.

## 2. Render service letrehozasa

1. Menj ide: https://render.com
2. New -> Blueprint
3. Valaszd ki a GitHub repot.
4. Render beolvassa a `render.yaml` fajlt.
5. Add meg az `API_TOKEN` erteket. Legyen hosszu, random titok.

Pelda token:

```text
konyhamemoria-ide-irj-egy-hosszu-random-szoveget-2026
```

## 3. PUBLIC_BASE_URL atirasa

Amikor Render adott egy cimet, pl.

```text
https://konyhamemoria.onrender.com
```

a Render dashboardon az Environment reszben ird at:

```text
PUBLIC_BASE_URL=https://konyhamemoria.onrender.com
```

Utana Manual Deploy -> Deploy latest commit.

## 4. Gyors ellenorzes

Nyisd meg:

```text
https://konyhamemoria.onrender.com/api/health
```

Ha ilyet latsz, el:

```json
{"ok":true,"app":"konyhamemoria"}
```

## 5. iOS app config

App Store build elott a gepeden:

```powershell
$env:KM_API_BASE="https://konyhamemoria.onrender.com"
$env:KM_API_TOKEN="ugyanaz-a-token-amit-renderen-megadtal"
npm run ios:sync
```

Ettol a generalt `www/app-config.js` mar az internetes backendet fogja hivni.

## Fontos

- A backend privat tokennel vedett.
- A receptek es fotok a Render persistent diskre mennek.
- Ha Renderen nincs persistent disk, az adatok deploy/ujrainditas utan elveszhetnek.
- App Storehoz a backendnek HTTPS-en kell futnia.
