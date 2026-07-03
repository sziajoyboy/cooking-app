# Konyhamemoria - iOS / App Store ut

Ez a projekt most App Store iranyba van elokeszitve Capacitorral, de a vegso iOS buildhez Mac + Xcode kell.

## Ami mar kesz

- `capacitor.config.json`
- `www/` mobil web asset mappa generalasa
- `npm run mobile:prepare`
- iOS platform csomag: `@capacitor/ios`
- API base kulon configban: `app-config.js`

## Fontos architektura

Az iOS app nem tudja magaba csomagolni a mostani Node/Express backendet ugy, ahogy Windows-on fut.

App Store buildhez a frontendnek HTTPS backend URL-t kell hivnia:

```js
// app-config.js
window.KM_CONFIG = {
  apiBase: 'https://api.sajat-domain.hu'
};
```

Ha `apiBase` ures, akkor a webapp a sajat originjen keresi az API-t. Ez jo lokal fejleszteshez:

```txt
http://localhost:3210
```

De iOS appban az ures API base nem eleg, mert ott nincs helyi Express szerver.

## Backend opciok

### 1. Hosted privát backend - javasolt

Tedd ki a `server.js`-t egy kis VPS-re / Renderre / Railwayre / Fly.io-ra / sajat NAS-ra HTTPS moge.

Elony:
- megmarad a mostani import pipeline
- megmarad a JSON fajlos vagy kesobb SQLite mentés
- iOS appbol is mukodik URL import, foto upload, allapotmentes

### 2. Natív/on-device storage

Kesobb at lehet allitani Capacitor Filesystem/SQLite alapu tarolasra.

Elony:
- teljesen offline

Hatrany:
- a recept URL importhoz akkor is kell backend vagy valamilyen proxy, mert CORS/scraping iOS WebView-bol nem lesz stabil

## Mac/Xcode lepesek

Mac gepen:

```bash
cd recept-app
npm install
npm run mobile:prepare
npm run ios:add
npm run ios:sync
npm run ios:open
```

Ez megnyitja Xcode-ban az iOS projektet.

Xcode-ban:

1. Bundle Identifier ellenorzese:
   `hu.konyhamemoria.app`
2. Signing & Capabilities:
   Apple Developer Team kivalasztasa
3. App ikonok beallitasa
4. Kamera/fotok jogosultsagi szovegek hozzaadasa, ha natív foto permission kell
5. Product -> Archive
6. Distribute App -> App Store Connect

## App Store elott meg kell

- Apple Developer Program tagsag
- App Store Connect app rekord
- app ikon 1024x1024
- screenshotok iPhone meretekre
- privacy nutrition / adatkezeles leiras
- HTTPS backend
- teszteles valodi iPhone-on TestFlighttal

## Lokalis ellenorzes Windows-on

```bash
npm start
npm run mobile:prepare
npx cap doctor
```

Windows-on iOS-t buildelni nem lehet, de a Capacitor projekt elokeszitheto.

## Render deploy status

A projektben mar van Render-elokeszites:

- `render.yaml`
- `.env.example`
- `DEPLOY_RENDER.md`
- `/api/health`
- `API_TOKEN` szerveroldali vedelem
- `apiToken` kliensoldali config
- `DATA_DIR`, `UPLOAD_DIR`, `PUBLIC_BASE_URL` env tamogatas

App Store build elott a generalt mobil configot igy keszitsd:

```powershell
$env:KM_API_BASE="https://konyhamemoria.onrender.com"
$env:KM_API_TOKEN="ugyanaz-a-token-amit-renderen-megadtal"
npm run ios:sync
```

Lokalis fejleszteshez ezek maradhatnak uresen.
