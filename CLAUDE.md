# CLAUDE.md

Radni naziv projekta: **Zalihe** (menja se kasnije).

SaaS aplikacija za praćenje zaliha za male firme, sa prvim fokusom na WooCommerce webshopove u Srbiji i regionu. Autor radi sam, 10-20h nedeljno. Kompletna specifikacija je u `docs/SPEC.md` i treba je pročitati pre većih izmena.

## Stack

- Backend: ASP.NET Core (.NET 10), PostgreSQL, EF Core, Hangfire (Postgres storage)
- Frontend: React + TypeScript + Vite, React Router, TanStack Query, Mantine
- Autentifikacija: ASP.NET Core Identity, cookie (frontend i API na istoj adresi, bez JWT-a)
- API klijent za frontend se generiše iz OpenAPI specifikacije, ne piše se ručno
- Lokalni razvoj: Docker Compose (Postgres, WordPress + WooCommerce za testiranje integracije)

## Struktura

```
src/
  Zalihe.Domain/          entiteti i domenska pravila, bez zavisnosti
  Zalihe.Application/     servisi i slučajevi korišćenja, interfejsi (npr. ISalesChannel)
  Zalihe.Infrastructure/  EF Core, WooCommerce klijent, email, Hangfire poslovi
  Zalihe.Web/             API kontroleri, webhook endpointi, servira React build
  web/                    React aplikacija (Vite)
tests/
  Zalihe.Domain.Tests/
  Zalihe.Application.Tests/
  Zalihe.IntegrationTests/
docs/
  SPEC.md
  DESIGN.md
  ARCHITECTURE.md
  DEPLOY.md
  mockups/
```

`docs/ARCHITECTURE.md` objašnjava slojeve, fajlove i redosled dodavanja funkcionalnosti. Dopunjuje se kad se struktura promeni.

## Konvencije

- Kod, identifikatori, komentari i commit poruke na engleskom. UI je višejezičan (vidi "Prevodi").
- Clean Architecture "light": bez MediatR-a, CQRS-a i event sourcinga. Obični servisi sa jasnim metodama.
- Svaka tabela sa podacima firme ima `TenantId`. Filtriranje ide preko EF Core global query filtera, nikad ručno u upitima.
- Stanje zaliha se nikad ne menja direktno. Svaka promena je novi `StockMovement`, a `StockLevel` se ažurira u istoj transakciji.
- `StockMovement` se nikad ne menja ni ne briše. Greška se ispravlja novim kretanjem (korekcijom).
- Količine: `decimal(18,3)`. Novac: `decimal(18,2)`. Vreme: `DateTimeOffset` u UTC.
- Nikad ne čuvati lične podatke kupaca iz porudžbina (ime, adresa, telefon, email).
- API ključevi kanala se čuvaju šifrovani (ASP.NET Data Protection).

## API spreman za mobilnu aplikaciju

Posle v1 planirana je React Native (Expo) aplikacija koja koristi isti API. Zato od početka:

- Sva poslovna logika je u API-ju. React komponente samo prikazuju i šalju podatke.
- API ne zavisi od serverske sesije niti od cookie-ja, osim za samu autentifikaciju.
- Autentifikacija se konfiguriše tako da kasnije može da prihvati i cookie (web) i bearer token (mobilna) preko `IdentityConstants.BearerAndApplicationScheme`. U v1 se koristi samo cookie.
- Antiforgery zaštita važi samo za zahteve autentifikovane cookie-jem, ne za bearer token.
- Liste uvek imaju paginaciju, pretragu i filtriranje na serveru.
- Svi endpointi su opisani u OpenAPI specifikaciji (tipovi odgovora, statusni kodovi), jer se isti generisani klijent koristi i u mobilnoj aplikaciji.
- Greške se vraćaju u jedinstvenom formatu (`ProblemDetails`).

## Prevodi (i18n)

- Jezici: srpski latinica (`sr-Latn`, glavni i podrazumevani) i engleski (`en`).
- Frontend: `react-i18next`. Tekstovi su u `web/src/locales/sr-Latn.json` i `web/src/locales/en.json`. Nikad ne pisati tekst direktno u komponenti.
- Ključevi su grupisani po oblasti: `common.*`, `items.*`, `stock.*`, `channels.*`, `errors.*`.
- Svaki novi ključ se dodaje u oba fajla u istom zadatku. Test proverava da oba fajla imaju isti skup ključeva.
- API ne vraća prevedene poruke, već kodove grešaka sa parametrima (npr. `item.sku_duplicate`) u `ProblemDetails`. Frontend ih prevodi preko `errors.*` ključeva.
- Emailovi se prevode na backendu (`IStringLocalizer`, resx fajlovi) prema jeziku korisnika.
- Brojevi, datumi i novac se formatiraju preko `Intl` API-ja prema izabranom jeziku. Unos decimalnih brojeva mora prihvatiti zarez kao decimalni separator (`sr-Latn`).
- Jezik korisnika se čuva na korisniku (`User.Language`), a menja se u podešavanjima.

## Testovi

- Backend: xUnit, NSubstitute za lažne zavisnosti, Shouldly za čitljive provere.
- Unit testovi (`Zalihe.Domain.Tests`, `Zalihe.Application.Tests`): brzi, bez baze i mreže.
- Integracioni testovi (`Zalihe.IntegrationTests`): prava PostgreSQL baza preko Testcontainers i `WebApplicationFactory`. Obavezno pokrivaju izolaciju firmi (firma A ne vidi podatke firme B) i webhook endpoint.
- WooCommerce API se u testovima nikad ne poziva stvarno, već se koristi lažni `ISalesChannel` ili lažni HTTP handler.
- Frontend: Vitest + React Testing Library, samo za komponente sa logikom (forme, validacija, formatiranje brojeva).
- Struktura testa: Arrange / Act / Assert. Naziv: `Metoda_Situacija_OcekivaniRezultat`.
- Svaka ispravljena greška dobija test koji je reprodukuje.
- Pre završetka zadatka pokrenuti `dotnet test` i frontend testove. Zadatak nije gotov dok testovi ne prolaze.

## Dizajn

- Pre svakog rada na UI-ju pročitaj `docs/DESIGN.md`. Boje, fontovi, razmaci i zabrane iz njega su obavezni.
- Boje i fontovi idu isključivo preko Mantine teme (`web/src/theme.ts`), nikad hex vrednosti u komponentama.
- Makete su u `docs/mockups/`: PNG slike za izgled i HTML izvor za tačne boje, razmake i veličine. HTML je samo referenca, ne kopira se u projekat; ekrani se prave kao React komponente sa Mantine-om.

## Provera u browseru (Playwright)

- Posle svake izmene UI-ja (aplikacija ili landing) pregledaj je u browseru preko Playwright-a, ne samo kroz testove: snimci na telefonu (375 px), tabletu (768 px) i računaru (1280 px), plus provera da na 320 px nema horizontalnog skrola i da u konzoli nema grešaka.
- I za ostale izmene, kad se ponašanje vidi u aplikaciji, prođi tok kao korisnik (klikovi, forme, poruke o greškama), da proveriš da funkcionalno radi, ne samo da izgleda dobro.
- Playwright nije zavisnost projekta: `playwright-core` se instalira u privremeni folder van repoa i koristi instalirani Edge (`channel: 'msedge'`) ili već skinuti Chromium. Ne dodaje se u `package.json` bez pitanja.
- Aplikacija: pokrenuti API i `npm run dev`, pa otvarati `http://localhost:5173`. Landing se otvara preko lokalnog HTTP servera (npr. `python -m http.server` u `landing/`), ne preko `file://`, jer browser tada blokira fontove.
- Snimci se ne commit-uju; korisniku se pokazuje šta je provereno i šta nije u redu.

## Pravila rada

- Radi u malim koracima: jedna funkcionalnost po zadatku, od baze do ekrana.
- Ne dodavati funkcionalnosti koje su u `docs/SPEC.md` navedene kao van obima v1, čak ni "usput".
- Pre dodavanja nove NuGet ili npm zavisnosti, pitaj.
- Domenska logika (obračun stanja, obrada porudžbina) mora imati unit testove.
- Posle izmena API-ja regeneriši TypeScript klijent.
- Posle svake migracije proveri da global query filteri i dalje važe za nove entitete.

## Komande

```bash
docker compose up -d --wait                                # Postgres (localhost:5433), WordPress (localhost:8080), Mailpit (emailovi: localhost:8025)
dotnet run --project src/Zalihe.Web --launch-profile http  # API na http://localhost:5131
dotnet run --project src/Zalihe.Web --launch-profile https # isto, plus https://localhost:7135; potrebno za povezivanje prodavnice bez ključeva (wc-auth)
cd src/web && npm run dev                                  # React na http://localhost:5173, /api ide na backend
cd src/web && npm run dev:slow                             # isto, ali svaki API zahtev kasni 1,5 s (da se vide loaderi i animacije)
cd src/web && npm run dev:https                            # https na https://<IP Mac-a>:5174 za proveru na telefonu (kamera radi samo na https); telefon jednom upozori na sertifikat
dotnet test                                                # svi .NET testovi
cd src/web && npm test                                     # frontend testovi (Vitest)
cd src/web && npm run build && npm run lint                # frontend build i lint
cd src/web && npm run api                                  # osveži openapi.json iz pokrenutog API-ja i regeneriši klijent

# WooCommerce test prodavnica (http://localhost:8080, admin / admin): instalira WordPress,
# WooCommerce i test proizvode, i ispiše nov API ključ za Zalihe. Može da se pokrene ponovo.
docker compose run --rm wpcli bash /scripts/setup.sh
# još 60 proizvoda, za proveru većeg uvoza (posle setup.sh; može ponovo); broj serije (2, 3…) dodaje novih 60
docker compose run --rm wpcli bash /scripts/more-products.sh
# demo prodavnica odeće "Nit" za pokazivanje klijentima (posle setup.sh; može ponovo): srpski, slike,
# početna strana, dostava, pouzeće i nabavne cene ("Cost of goods sold"). Test proizvodi ostaju, ali su sakriveni iz prodavnice.
docker compose run --rm wpcli bash /scripts/demo.sh
# druga test prodavnica (http://localhost:8081, admin / admin), npr. za povezivanje još jedne prodavnice
docker compose --profile shop2 up -d --wait
docker compose --profile shop2 run --rm wpcli2 bash /scripts/setup.sh
# od druge prodavnice napravi demo pržionicu kafe "Zrno" (posle setup.sh; može ponovo)
docker compose --profile shop2 run --rm wpcli2 bash /scripts/demo.sh zrno

# cela produkcija lokalno (aplikacija, Postgres, Caddy na https://localhost:8443), pre servera; vidi docs/DEPLOY.md
docker compose -f deploy/docker-compose.yml up -d --build --wait

# migracije
dotnet ef migrations add NazivPromene -p src/Zalihe.Infrastructure -s src/Zalihe.Web -o Persistence/Migrations
dotnet ef database update -p src/Zalihe.Infrastructure -s src/Zalihe.Web
```

Postgres iz Dockera je na portu 5433, jer je 5432 zauzet lokalno instaliranim PostgreSQL-om.

Za proveru na telefonu: u `.env` staviti `SHOP_MEDIA_HOST=<IP Mac-a>:8080` (`ipconfig getifaddr en0`), pa `docker compose up -d` i ponovni uvoz proizvoda. Tada WooCommerce vraća slike na toj adresi umesto na `localhost`, pa ih telefon vidi.
