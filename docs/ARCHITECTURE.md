# Arhitektura i način rada

Ovaj dokument objašnjava kako je projekat organizovan, zašto postoji svaki fajl i kako se dodaje nova funkcionalnost. Opisuje stanje posle koraka „Izveštaji” i dopunjuje se posle svakog većeg koraka.

Pravila projekta su u [`CLAUDE.md`](../CLAUDE.md), a specifikacija v1 u [`SPEC.md`](SPEC.md).

---

## 1. Način rada

**Mali koraci koji se mogu proveriti.** Svaki korak je jedna zaokružena celina koja radi i ima testove: prvo kostur, zatim prijava, pa frontend. Ako nešto pođe naopako, zna se tačno u kom koraku, a git istorija se čita kao dnevnik projekta. Zato su commitovi mali i imaju opis šta je urađeno i zašto.

**Pravila iz CLAUDE.md kao ugovor.** Pre svakog koraka se čitaju SPEC i CLAUDE.md i poštuju se ograničenja: bez novih paketa bez dogovora, `TenantId` na svim podacima firme, kodovi grešaka umesto poruka, API spreman za mobilnu aplikaciju. CLAUDE.md je „ustav” projekta. Kad je odluka jednom zapisana, ne donosi se ponovo svaki put.

**Proveri, pa tvrdi.** Nijedan korak nije gotov dok nije pokrenut: build, testovi, pravi HTTP poziv, pregled OpenAPI dokumenta. Kad nešto padne, prvo se istražuje uzrok, pa se tek onda popravlja.

**Testovi protiv prave baze.** Integracioni testovi podižu pravi Postgres u Dockeru. Lažna baza u memoriji ne proverava ograničenja, transakcije ni SQL, a baš tu nastaju greške koje su bitne.

**Najjednostavnije rešenje koje ne zatvara vrata.** Primer: Identity je podešen tako da kasnije prihvati bearer token za mobilnu aplikaciju, ali se sada koristi samo cookie. Buduća potreba se ne pravi unapred, samo se pazi da ne bude onemogućena.

---

## 2. Arhitektura: zašto četiri projekta

```
Zalihe.Web  ──►  Zalihe.Infrastructure  ──►  Zalihe.Application  ──►  Zalihe.Domain
(HTTP)           (baza, Identity, spolja)     (slučajevi korišćenja)    (pravila, entiteti)
```

Strelica znači „zna za” (ima referencu). Ključno pravilo: **unutrašnji slojevi ne znaju za spoljne.**

| Sloj | Šta sadrži | Zašto je odvojen |
|---|---|---|
| **Domain** | Entiteti (`Tenant`) i pravila (naziv firme ne sme biti prazan) | Nema nijednu zavisnost, ni EF Core ni ASP.NET. Najvažnija logika (obračun stanja, obrada porudžbina) može da se testira za milisekunde, bez baze. |
| **Application** | Slučajevi korišćenja, interfejsi (`ISalesChannel`), zajednički tipovi (`AppError`) | Opisuje *šta* aplikacija radi, ne *kako*. Jezgro radi sa `ISalesChannel` i ne zna da WooCommerce postoji. |
| **Infrastructure** | EF Core, Postgres, Identity, WooCommerce klijent, šifrovanje tajni, Hangfire, kasnije email | Sve što priča sa spoljnim svetom. Promena baze ili email servisa dira samo ovaj sloj. |
| **Web** | Kontroleri, filteri, konfiguracija, servira React | Tanak sloj koji HTTP zahtev pretvara u poziv servisa i rezultat u HTTP odgovor. |

Ovo je „Clean Architecture light”: slojevi postoje, ali nema MediatR-a, CQRS-a i sličnih šablona. Servis je obična klasa sa metodama koju kontroler direktno poziva.

**Kompromis:** `AccountService` je u Infrastructure, a ne u Application. Radi sa `UserManager<User>` iz Identity biblioteke, a `User` nasleđuje `IdentityUser`, koji je infrastrukturni tip. Da je u Application, taj sloj bi zavisio od Identity-ja. Poslovni servisi (artikli, zalihe) idu u Application.

---

### Izolacija firmi (multi-tenancy)

Sve firme dele jednu bazu. Najvažnije pravilo projekta je da **firma A nikad ne vidi podatke firme B**. To ne zavisi od toga da li je neko u upitu setio da napiše `where TenantId = ...`, već je ugrađeno u četiri sloja zaštite:

```
prijava ──► cookie sa claimom "tenant_id"
              │
              ▼
TenantMiddleware ──► TenantContext.Set(tenantId)          (jednom po zahtevu)
              │
              ▼
AppDbContext: global query filter  "TenantId == trenutna firma"
              │                    (EF ga dodaje u SVAKI upit za ITenantOwned entitete)
              ▼
SaveChanges: provera da novi podatak pripada trenutnoj firmi
```

1. **Claim u cookie-ju.** Pri prijavi `AppClaimsPrincipalFactory` upisuje `tenant_id` u cookie, pa se firma ne čita iz baze pri svakom zahtevu.
2. **`TenantContext`** čuva firmu za trajanje zahteva. Kasnije će ga webhookovi i pozadinski poslovi postavljati eksplicitno.
3. **Global query filter.** Svaki entitet koji implementira `ITenantOwned` automatski dobija filter, pa servis piše samo `db.Items.Where(i => i.Sku == sku)`, a SQL dobija i `AND "TenantId" = @tenant`.
4. **Bez firme nema podataka.** Upit bez postavljene firme baca izuzetak, umesto da vrati sve ili ništa. A `SaveChanges` odbija da upiše podatak sa tuđim `TenantId`.

Test `TenantFilterTests` pada čim neko doda entitet sa kolonom `TenantId` koji nema filter, a `ItemsTests` proverava da firma B ne vidi i ne može da otvori artikal firme A.

### Zalihe: kretanja i stanje

Najvažnije pravilo projekta: **stanje se nikad ne menja direktno, a uvek je jednako zbiru kretanja.**

```
POST /api/items/{id}/movements  (prijem, prodaja, povrat, korekcija na prebrojano)
  │
  ▼  StockService.RecordAsync
BEGIN TRANSACTION
  SELECT stanje artikla ... FOR UPDATE      ← drugo kretanje za isti artikal čeka ovde
  StockMovement.Receipt/Sale/Return/AdjustmentToCount   (pravila predznaka u domenu)
  StockLevel.Apply(kretanje)                (stanje += količina)
  SaveChanges                               (kretanje i stanje zajedno)
COMMIT
```

- **Kretanje se samo dodaje.** `StockMovement` nema metode za izmenu, a API nema endpoint za izmenu ni brisanje. Greška se ispravlja korekcijom.
- **Predznak čuva domen:** prijem i povrat su `+`, prodaja je `−` (korisnik upisuje pozitivnu količinu), a korekcija je razlika između prebrojanog i trenutnog stanja, koju računa API, ne korisnik.
- **Istovremeni unosi:** red sa stanjem se zaključava (`LockStockLevelAsync`, `SELECT … FOR UPDATE`), pa se kretanja za isti artikal izvršavaju jedno za drugim. `RowVersion` (Postgres `xmin`) je dodatna zaštita. Test `Record_TenConcurrentReceipts_NoneIsLost` to proverava.
- **Stanje sme u minus**, jer porudžbine sa sajta stižu bez obzira na stanje. Forma za ručnu prodaju samo upozori.
- **Status** (`StockStatusRules`): ≤ 0 je „Nema na stanju”, ≤ minimuma je „Ispod minimuma”, ostalo „Na stanju”. Isti uslovi se koriste kao SQL filter u listi.
- **Ponovni obračun** (`StockRecalculationService`, `POST /api/stock/recalculate`, „Provera stanja” u Podešavanjima): prvo nađe artikle čije se stanje ne slaže sa zbirom kretanja, pa svaki zaključa kao pri novom kretanju (redom po ID-ju), ponovo sabere i ispravi (`StockLevel.Reconcile`). Kretanja se ne menjaju i ne dodaju. Ispravljeno stanje ide u prodavnicu, a svaka ispravka se loguje kao upozorenje, jer znači grešku u kodu.

### Porudžbine: primenjuje se samo razlika

Prodavnica za istu porudžbinu šalje mnogo događaja: duplirane, zakasnele, van redosleda. Zato se ne obrađuje svaki prelaz statusa („otkazana” → vrati robu), već se svaki put izračuna **koliko robe porudžbina treba da drži sada** i primeni samo razlika prema onome što već drži (SPEC 6).

```
OrderService.ProcessAsync(kanal, porudžbina iz prodavnice)
  │
BEGIN TRANSACTION
  SELECT porudžbina ... FOR UPDATE           ← drugi događaj za istu porudžbinu čeka ovde
  SELECT stavke porudžbine                   (posebnim upitom, posle zaključavanja)
  ExternalOrder.Apply(status, vreme, stavke) → spisak razlika po artiklu
      stariji događaj od poslednjeg?  → ništa
      za svaku stavku: željeno = aktivan status ? naručeno : 0
                       razlika = željeno − već primenjeno
  za svaku razliku (artikli uvek istim redom):
      zaključaj stanje artikla, Sale ili Return sa ExternalRef = broj porudžbine
  SaveChanges
COMMIT
```

- **Aktivni statusi** su `processing`, `on-hold` i `completed`. Sve ostalo (`pending`, `cancelled`, `refunded`, `failed`...) drži 0, pa otkazivanje samo vraća robu.
- **Stavka koje više nema** u porudžbini tretira se kao naručeno 0.
- **Nepovezan proizvod** (nema artikal u Zalihama) se čuva kao stavka bez artikla i ništa ne skida. Kad se proizvod poveže, isti događaj ponovo obrađen skida robu (`Apply` sa istim vremenom je dozvoljen).
- **Roba se vraća istom artiklu** sa kog je skinuta, čak i ako je proizvod u međuvremenu povezan sa drugim artiklom.
- **Dva događaja za novu porudžbinu u istom trenutku** (WooCommerce šalje `order.created` i odmah `order.updated`): porudžbina se upisuje sa `INSERT … ON CONFLICT DO NOTHING`, pa drugi upis sačeka prvu transakciju i ne uradi ništa, a zatim sačeka zaključavanje. Nijedan ne pada.

### Obaveštenja u realnom vremenu (SignalR, SPEC 11.1)

Otvoren ekran sam prikaže promenu koju je napravio neko drugi iz firme ili prodavnica, bez osvežavanja stranice.

```
SaveChanges (Item, ItemImage, StockLevel, StockMovement, ExternalOrder(+Line), Receipt(+Line))
  │  AppDbContext zapamti firme čiji su se podaci promenili
  ▼
bez transakcije: odmah   │   u transakciji: tek posle COMMIT-a (DataChangeTransactionInterceptor);
                         │   posle ROLLBACK-a se zaboravi
  ▼
IDataChangeNotifier ──► HubDataChangeNotifier ──► ChangesHub, grupa "tenant:{id}" ──► "dataChanged" (bez podataka)
  ▼
web: useLiveUpdates ──► sakupi poruke 1 s ──► invalidateQueries za /api/items, orders, receipts, stock, dashboard, reports
```

- **Poruka ne nosi podatke**, pa uloge ne utiču na hub: ekran ponovo pita API, a API vraća ono što uloga sme da vidi (npr. bez nabavnih cena).
- **Firma se uzima iz prijave** (claim `tenant_id` u `OnConnectedAsync`), nikad od klijenta, pa niko ne može da uđe u grupu druge firme. Hub traži prijavu i zatvara vezu kad prijava istekne.
- **Jedno mesto za sve:** obaveštenje šalje `AppDbContext`, pa ga dobijaju i zahtevi i Hangfire poslovi (webhookovi, usklađivanje porudžbina) bez koda u servisima. Knjigovodstvo sinhronizacije (veze sa proizvodima, status kanala, webhook događaji) je namerno izostavljeno, da slanje stanja u prodavnicu ne osvežava sve ekrane.
- **Tab koji je napravio promenu ne dobija poruku:** `customFetch` uz svaki zahtev koji menja podatke šalje `X-Connection-Id` (id SignalR veze tog taba), a server šalje grupi bez te veze (`GroupExcept`). Taj tab već osvežava ono što je promenio u `onSuccess` mutacije, pa se izbegava suvišan upit. Ostali tabovi istog korisnika i ostali iz firme dobijaju poruku. Zaglavlje šalje klijent, ali njime može samo sebi da preskoči poruku, jer tuđi id ne vidi. Pozadinski poslovi nemaju zahtev, pa poruka ide svima.
- **Propuštene poruke nisu problem:** posle ponovnog povezivanja frontend osveži sve podatke firme. Prvo povezivanje se ponavlja dok ne uspe (0, 2, 5, 10, pa na 30 s).
- **Fajlovi:** `Application/Common/IDataChangeNotifier.cs`, `Infrastructure/Persistence/DataChangeTransactionInterceptor.cs`, `Web/Realtime/ChangesHub.cs` i `HubDataChangeNotifier.cs`, `web/src/lib/liveUpdates.ts` (hook se poziva u `AppLayout`). Testovi: `IntegrationTests/Realtime/ChangesHubTests.cs` (negotiate pa pravi WebSocket sa SignalR JSON protokolom preko `HubListener`-a, bez SignalR klijent paketa) i `liveUpdates.test.ts`.

## 3. Folder struktura

```
zalihe/
├── CLAUDE.md                  pravila projekta
├── docs/
│   ├── SPEC.md                specifikacija v1
│   ├── ARCHITECTURE.md        ovaj dokument
│   └── DEPLOY.md              server, domen, email, backup i postavljanje
├── Dockerfile                 produkcijski image (React build + API)
├── deploy/                    produkcija: compose sa Caddyjem, skripte za deploy i backup
├── Zalihe.slnx                solution: spisak svih .NET projekata
├── dotnet-tools.json          lokalni .NET alati (dotnet-ef)
├── docker-compose.yml         Postgres, WordPress, MariaDB za razvoj
├── .gitignore                 šta git ne prati (bin/, obj/...)
├── src/
│   ├── Zalihe.Domain/
│   ├── Zalihe.Application/
│   ├── Zalihe.Infrastructure/
│   ├── Zalihe.Web/
│   └── web/                   React aplikacija
├── tests/
│   ├── Zalihe.Domain.Tests/
│   ├── Zalihe.Application.Tests/
│   └── Zalihe.IntegrationTests/
└── video/                     promo snimci: pravila (STIL.md), alati i scenariji; nije deo aplikacije
```

**Unutar projekata, folderi su po oblasti, ne po tehničkoj vrsti.** Na primer `Web/Auth/` sadrži kontroler, zahteve, filter i podešavanje za prijavu, umesto da budu razbacani po `Controllers/`, `Models/` i `Filters/`. Kad se radi na prijavi, sve je na jednom mestu. Artikli dobijaju `Web/Items/`, `Domain/Items/` i tako dalje.

---

## 4. Fajl po fajl

### Koren projekta

**`Zalihe.slnx`**: novi XML format solution fajla (.NET 10). Samo nabraja projekte, da bi `dotnet build` i `dotnet test` u korenu obuhvatili sve, a VS Code (C# Dev Kit) znao šta da učita.

**`dotnet-tools.json`**: manifest lokalnih alata. U njemu je `dotnet-ef` (komanda za migracije) sa tačnom verzijom. Na drugom računaru `dotnet tool restore` instalira istu verziju. Alat nije globalni, pa svaki projekat ima svoju verziju.

**`docker-compose.yml`**: tri servisa za razvoj:
- `postgres`: baza aplikacije. Port je `5433:5432` (host:kontejner), jer je 5432 zauzet lokalno instaliranim PostgreSQL-om. `healthcheck` omogućava da `docker compose up --wait` sačeka dok baza stvarno ne primi konekcije.
- `mariadb` i `wordpress`: WordPress traži MySQL/MariaDB, i tu se instalira WooCommerce za testiranje integracije. `depends_on: condition: service_healthy` znači da WordPress ne kreće dok baza nije spremna.
- `wpcli`: WP-CLI za podešavanje test prodavnice; ne pokreće se sa `up` (profil `tools`), nego `docker compose run --rm wpcli bash /scripts/setup.sh`.
- `volumes`: imenovani volumeni čuvaju podatke kad se kontejneri ugase. `docker compose down` ih ne briše, `docker compose down -v` ih briše.

**`Dockerfile`** i **`.dockerignore`**: produkcijski image u tri koraka.
1. `node` napravi React build.
2. `dotnet sdk` objavi API. Projektni fajlovi se kopiraju pre koda, pa se paketi ponovo preuzimaju samo kad se promene.
3. Mali `aspnet` image dobije oba: React ide u `wwwroot`.

Radi kao korisnik `app`, ne root. Folder `/data/keys` (ključevi za šifrovanje) pravi se unapred sa tim vlasnikom, pa nov volumen nasledi vlasnika i aplikacija može u njega da piše.

**`deploy/`**: produkcija, opisana u `docs/DEPLOY.md`.
- `docker-compose.yml`: aplikacija, Postgres i Caddy. Aplikacija i baza nisu objavljene napolje, samo Caddy na 80 i 443. Sva podešavanja su promenljive okruženja iz `deploy/.env` (`Email__Host` je `Email:Host`).
- `Caddyfile`: HTTPS sa automatskim sertifikatom i bezbednosna zaglavlja.
- `ci-deploy.sh`: jedino što ključ iz `.github/workflows/deploy.yml` sme da pokrene na serveru (DEPLOY 15).
- `nginx/lagerko.com.conf`: landing strana i preusmerenje sa `www` na trenutnom serveru, gde HTTPS radi Nginx (DEPLOY 13).
- `deploy.sh`, `backup.sh` i `restore.sh`. Backup uvek čuva bazu i ključeve zajedno, jer jedno bez drugog ne vredi.

**`docker/woocommerce/setup.sh`**: pravi lokalnu WooCommerce prodavnicu (SPEC 9): instalira WordPress i WooCommerce, podesi RSD i srpske separatore, doda test proizvode (šest prostih, među njima jedan bez zaliha i jedan koji ne postoji u aplikaciji, i majicu sa četiri varijacije veličina × boja) i pri svakom pokretanju napravi nov API ključ za Zalihe i ispiše ga. Može da se pokrene ponovo, jer proizvode ne duplira.

**`docker/woocommerce/zalihe-local-https.php`**: samo za lokalni razvoj. WooCommerce prihvata API ključeve samo preko HTTPS-a, a test prodavnica je na `http://localhost:8080`, pa ovaj dodatak (mu-plugin) REST zahteve tretira kao HTTPS. Prave prodavnice su na HTTPS-u i ovo im ne treba.

**`docker/woocommerce/zalihe-local-webhooks.php`**: samo za lokalni razvoj. WordPress odbija da šalje zahteve na privatne adrese (`host.docker.internal`) i portove osim 80, 443 i 8080, a WooCommerce webhookove šalje preko WP-Cron-a, koji u ovom kontejneru ne radi (sajt misli da je na `localhost:8080`, a to unutar kontejnera ne postoji). Dodatak dozvoljava adresu i port 5131 i isporučuje webhook odmah, u istom zahtevu u kom je porudžbina sačuvana. Zato uvek učitava i REST putanje `wc/v3`: kupovina u prodavnici je Store API zahtev (`wc/store`), za koji WooCommerce učitava samo njegove putanje, a telo webhooka se pravi internim `wc/v3` pozivom. Bez toga webhook nosi grešku `rest_no_route` umesto porudžbine i aplikacija ga zanemari. Prave prodavnice ovo nemaju: webhook šalju iz pozadinskog zahteva, u kom su učitane sve putanje.

### Zalihe.Domain

**`Tenants/Tenant.cs`**: firma, koren svih podataka. `LastManualOrderNumber` je broj poslednje ručne porudžbine; menja ga samo baza (`NextManualOrderNumberAsync`).
- Setteri su `private set`, pa spolja niko ne može da napiše `tenant.Name = ""`. Stanje se menja samo kroz konstruktor ili metode entiteta, a one čuvaju pravila.
- `Tenant(string name, DateTimeOffset createdAt)`: jedini javni način da se napravi firma. Odbija prazan naziv (`ThrowIfNullOrWhiteSpace`), skraćuje razmake (`Trim`) i odbija naziv duži od 200 znakova. Vreme prima kao parametar i ne zove sam `DateTime.Now`, pa u testu može da dobije tačno vreme.
- `Guid.CreateVersion7()`: GUID sa vremenskom oznakom. Rastu hronološki, pa su efikasniji kao ključ u bazi od nasumičnih GUID-ova.
- `private Tenant()`: prazan konstruktor samo za EF Core, koji njime pravi objekat pre nego što popuni polja iz baze.
- `NameMaxLength`: konstanta koju koriste i baza (dužina kolone) i validacija u API-ju, pa je broj 200 napisan samo na jednom mestu.

**`Tenants/ITenantOwned.cs`**: oznaka „ovo su podaci firme”. Ima samo `TenantId`. Svaki entitet koji ga implementira automatski dobija global query filter.

**`Items/Item.cs`**: artikal. Konstruktor i `Update()` čuvaju ista pravila (`Update()` prvo proveri sve vrednosti, pa tek onda menja, da odbijena izmena ne ostavi artikal napola izmenjen): naziv i šifra su obavezni i skraćuju se, prazni neobavezni tekstovi postaju `null`, minimalna zaliha i cene ne mogu biti negativne. Količina može imati najviše 3 decimale, a novac 2 (`HasAtMostDecimals()`), što odgovara kolonama `decimal(18,3)` i `decimal(18,2)`. Svaka WooCommerce varijacija je poseban artikal, a `GroupName` služi samo za grupisanje u prikazu. Artikal se **nikad ne briše**, jer mu istorija kretanja mora ostati: `Deactivate()` ga sklanja iz liste i izbora, a `Activate()` vraća.

**`Items/ItemChange.cs`**: dnevnik izmena artikla: napravljen, izmenjen (sa poljima staro → novo), deaktiviran, aktiviran. Kao i kretanja, zapisi se samo dodaju. `Item.Update()` vraća spisak polja koja su se stvarno promenila, sa vrednostima u neutralnom obliku (`"12.5"`, `"kom"`), a frontend ih formatira za jezik korisnika. Ako se ništa nije promenilo, zapisa nema.

**`Items/Unit.cs`**: jedinica mere kao `enum` (kom, kg, g, l, ml, m, pak). Fiksna lista omogućava da se količine u izveštajima sabiraju. U API-ju putuje kao kod (`"kom"`), a frontend ga prevodi (`items.units.kom`, na engleskom „pcs”).

**`Stock/StockMovement.cs`**: jedno kretanje zaliha. Fabričke metode `Receipt`, `Sale`, `Return`, `Adjustment` i `AdjustmentToCount` jedine prave kretanje i čuvaju predznak i broj decimala. `AdjustmentToCount` vraća `null` kad je prebrojano isto kao trenutno, jer nema šta da se upiše.

**`Stock/StockLevel.cs`**: trenutno stanje artikla, keš zbira kretanja. Menja se samo kroz `Apply(kretanje)`. `RowVersion` je token za istovremene izmene. Novi artikal dobija stanje 0 u istom čuvanju.

**`Stock/StockStatus.cs`**: status zaliha i `StockStatusRules.For(količina, minimum)`.

**`Users/Languages.cs`**: podržani jezici (`sr-Latn`, `en`), podrazumevani jezik i `IsSupported()` za proveru. Ovo je domensko pravilo, pa je ovde, a ne u Web-u.

**`Channels/SalesChannel.cs`**: povezana prodavnica (za sada samo WooCommerce, jedna po firmi). Ključevi i tajna za webhookove se čuvaju **samo šifrovani**; domen ih nikad ne vidi kao čist tekst. Status je `Connected` ili `Error`, uz kod poslednje greške (`LastErrorCode`, npr. `channel.unauthorized`) i vreme od kad prodavnica ne radi (`FailingSince`, od prvog neuspeha u nizu). Greške kanala (SPEC 7.6): `RecordFailure()` beleži neuspeh pozadinskog posla, a kanal prelazi u `Error` tek kad prodavnica ne radi bar `ErrorAfter` (30 minuta), jer jedan neuspeh je često prolazan (restart, spor hosting) i ne treba da uzbuni vlasnika. `MarkFailed()` je za proveru koju je korisnik sam pokrenuo, pa greška odmah važi. Svaki uspešan kontakt (`MarkConnected()`) briše grešku i vreme. Migracija `AddChannelFailingSince`. `NormalizeBaseUrl()` pretvara „zrno.rs/” u „https://zrno.rs”: dozvoljen je samo https, osim http-a na lokalnom računaru (test prodavnica), a adresa ne sme imati upit ni fragment.

**`Channels/ShopAuthorization.cs`**: započeto povezivanje prodavnice preko njene stranice za odobrenje (wc-auth, SPEC 7.1). Token (256 bita) ide prodavnici i browseru, a u bazi je samo njegov SHA-256, kao kod poziva. Važi sat vremena (`ValidFor`), ključeve prima jednom (`ReceiveKeys`) i čuva ih šifrovane, kao kanal. Migracija `AddShopAuthorizations`.

**`Channels/ItemChannelMapping.cs`**: veza artikla sa proizvodom u prodavnici: `ExternalId` je ID prostog proizvoda ili varijacije, a `ParentExternalId` ID varijabilnog proizvoda (za varijacije). Konstruktor odbija artikal i prodavnicu različitih firmi. U bazi su dva jedinstvena indeksa: proizvod pripada jednom artiklu `(ChannelId, ExternalId)`, a artikal jednom proizvodu po prodavnici `(ChannelId, ItemId)`.

**Slanje stanja na vezi** (`ItemChannelMapping`): `StockChangedAt` je oznaka „stanje artikla se promenilo, a prodavnica ga još nema” (null kad je prodavnica ažurna), a `PushedStock` poslednje stanje poslato prodavnici. `ShopStock()` zaokružuje naniže na ceo broj, jer WooCommerce stanje je ceo broj: 2,5 kg se prikazuje kao 2, nikad kao više nego što ima. Migracija `AddStockPush`.

**Slika proizvoda na vezi** (`ItemChannelMapping.ImageUrl`): adresa glavne slike proizvoda u prodavnici. Čuva se na vezi, a ne na artiklu, jer pripada prodavnici: uvoz i dalje ne menja postojeće artikle, a svaki uvoz osvežava slike i već povezanih proizvoda. Slika se ne kopira, nego se prikazuje sa adrese prodavnice. `SetImageUrl()` ne veruje prodavnici: sve što nije apsolutna http(s) adresa razumne dužine znači „bez slike”, da pokvaren proizvod ne obori uvoz. Migracija `AddChannelProductImages`. `ItemDto.ImageUrl` je ta slika, osim kad artikal ima sliku koju je dodao korisnik (vidi `ItemImage`).

**`Items/ItemImage.cs`**: slika koju je korisnik dodao artiklu; ima prednost nad slikom iz prodavnice. Jedna po artiklu (ključ je `ItemId`), najviše 2 MB. Čuva se u bazi (`bytea`), ne na disku: male su, jer ih browser smanji pre slanja, filter firme ih štiti kao sve ostale podatke, a backup baze ih pokriva. Vrsta se određuje po prvim bajtovima fajla (`DetectContentType`: JPEG, PNG, WebP), nikad po onome što kaže klijent; SVG se ne prima jer može da nosi skriptu. Migracija `AddItemImages`.

**`Orders/ExternalOrder.cs`**: porudžbina iz prodavnice, samo broj, status, vreme kad je naručena (`PlacedAt`, po prodavnici), vreme poslednje izmene i stavke, **bez podataka kupca**. `Apply(status, modifiedAt, stavke)` je cela logika iz SPEC 6 (vidi „Porudžbine: primenjuje se samo razlika”): vraća spisak `OrderStockChange` (artikal i promena stanja, negativna za prodaju), a za događaj stariji od poslednjeg vraća prazan spisak i ništa ne menja. Ista šifra proizvoda u više redova se sabira. `OrderLineSnapshot` je stavka onako kako je prodavnica šalje sada, sa artiklom sa kojim je proizvod povezan.

**Ručne porudžbine u `Orders/ExternalOrder.cs`** (SPEC 11.5): ista klasa, sa `Source` (`WooCommerce`, `Manual`), `ChannelId` koji je `null` za ručnu, i `Reference` i `Note`. `CreateManual(firma, broj, stavke, referenca, napomena, vreme)` napravi potvrđenu porudžbinu i odmah vrati promene stanja; broj je `R-0001` (`ManualNumber`). Stavka ručne porudžbine kao „proizvod” ima ID artikla, pa isti artikal dvaput postaje jedna stavka, a `Apply` radi bez izmene. `SetManualStatus(status, vreme)` primeni trenutne stavke sa novim statusom (`confirmed` ili `cancelled`, `ManualOrderStatus`), pa otkazivanje vraća robu, a ponovna potvrda je opet skida; vreme koje bi bilo starije od poslednje izmene zameni poslednjim, da se promena nikad ne zanemari. Statusi koji skidaju robu zavise od izvora (`ActiveStatuses` za prodavnicu, `ManualActiveStatuses` za ručnu), a `TakesStock` kaže da li ih porudžbina sada drži.

**`Receipts/Receipt.cs`, `Receipts/ReceiptLine.cs`** (SPEC 11.7, faza 0): prijem robe sa jednog dokumenta. Dobavljač, opcioni broj dokumenta, datum sa dokumenta, ko je uneo i kad je proknjiženo. `AddLine(artikal, količina, cena)` radi samo dok je nacrt (`Draft`) i samo sa artiklom iste firme; stavka pamti svoje mesto (`Position`), jer ID-jevi napravljeni u istoj milisekundi nemaju pouzdan redosled. `Post(vreme)` traži bar jednu stavku i posle toga se prijem ne menja; kretanja pravi servis. `DocumentKey` je dobavljač i broj dokumenta bez razlike u velikim slovima i razmacima (`KeyFor`), da se nađe isti dokument unet dvaput.

**`Items/Item.cs`, `ChangePurchasePrice(cena)`**: menja samo nabavnu cenu i vraća promenu za istoriju artikla; koristi je prijem robe.

**`Orders/ExternalOrderLine.cs`**: stavka porudžbine. `OrderedQuantity` je koliko porudžbina sada traži, a `AppliedQuantity` koliko je već skinuto sa stanja, pa novi događaj primenjuje samo razliku. `ItemId` je `null` dok proizvod nije povezan; kad je roba jednom skinuta, artikal stavke se više ne menja. Stavke pravi samo porudžbina (`internal` konstruktor). `Name` je naziv proizvoda iz prodavnice (npr. „Duks sa kapuljačom - Plavi, L”), da bi se na ekranu porudžbina videlo šta je nepovezan proizvod; čuva se poslednji poslat, a predugačak se skraćuje.

### Zalihe.Application

**`Common/AppError.cs`**: jedna greška koja ide klijentu: `Code` (npr. `auth.email_taken`), `Field` (koje polje forme) i `Params` (npr. `{min: 8}`). Na ovom tipu počiva cela i18n priča: API šalje kod, a frontend ga prevodi preko `errors.auth.email_taken` i ubacuje parametre u rečenicu „Lozinka mora imati najmanje {{min}} znakova”. Ista greška radi na oba jezika i u mobilnoj aplikaciji.

**`Common/ITenantContext.cs`**: „za koju firmu radi ova operacija”. `TenantId` baca izuzetak ako firma nije postavljena.

**`Common/IAppDbContext.cs`**: pristup podacima za servise. Implementira ga `AppDbContext`, pa Application ne zna za Postgres. Zbog `DbSet<T>` ovaj sloj referencira paket `Microsoft.EntityFrameworkCore` (isti koji koristi Infrastructure).

**`Common/PagedResult.cs`**: jedna strana liste: `Items`, `TotalCount`, `Page`, `PageSize`. Svaka lista u API-ju se pagira na serveru (najviše 100 po strani).

**`Items/ItemService.cs`**: slučajevi korišćenja za artikle:
- `ListAsync()`: pretraga po nazivu, šifri ili barkodu (bez obzira na velika i mala slova), filter po kategoriji, paginacija. Nijedan upit ne pominje `TenantId`, to radi filter.
- Sortiranje (`ItemSort`: naziv, stanje, prodaja za 30 dana, vrednost; `SortDirection`) radi u SQL-u, pa važi za celu listu, a ne samo za trenutnu stranu. Na kraju uvek dolaze naziv, šifra i ID, da strane budu iste svaki put i da se artikal sa istom vrednošću ne ponovi ni ne preskoči. Po vrednosti, artikli bez nabavne cene su na kraju u oba smera. Kad stignu uloge (SPEC 11.2), zaposlenom koji ne vidi nabavne cene sortiranje po vrednosti neće biti dozvoljeno, jer bi i sam redosled otkrio cene.
- `GetAsync()`: jedan artikal ili `null` (artikal druge firme za ovaj servis „ne postoji”).
- `GetCategoriesAsync()`: kategorije koje firma već koristi, za predloge u formi.
- `CreateAsync()` i `UpdateAsync()`: isti `SaveItemCommand` i ista provera (`ValidateAsync`): decimale (`validation.too_many_decimals` sa `{max}`) i jedinstvenost šifre (`item.sku_duplicate`; pri izmeni se sam artikal ne računa). Neaktivni artikli i dalje „zauzimaju” svoju šifru.
- `UpdateAsync()` i `SetActiveAsync()` za artikal druge firme vraćaju „ne postoji”, jer ga global query filter i ne pronalazi.
- `ListAsync()` podrazumevano izostavlja neaktivne; `IncludeInactive` ih uključuje.
- `ToDto`: izraz koji EF prevodi u SQL, pa se iz baze čitaju samo potrebne kolone.

**`Common/ICurrentUser.cs`**: `ICurrentUser` (ko je uneo kretanje i koja mu je uloga; Web ih čita iz cookie-ja) i `IUserDirectory` (imena korisnika za istoriju).

**`Common/PurchasePriceAccess.cs`**: jedino mesto koje odlučuje da li korisnik vidi nabavne cene i ono što se iz njih računa (SPEC 11.2): uloga iz cookie-ja i podešavanje firme `Tenant.EmployeesSeePurchasePrices`, čitano iz baze jednom po zahtevu, pa isključivanje važi od sledećeg zahteva. Pravilo je `UserRoles.SeesPurchasePrices` u domenu (koristi ga i `/api/auth/me`). Bez korisnika (poslovi, webhookovi) cene se vide. Koriste ga `ItemService` (cena i vrednost su `null`, sortiranje po vrednosti je `item.sort_not_allowed`, poslata nabavna cena je `item.purchase_price_not_allowed`, a izmena zadržava postojeću cenu), `ItemHistoryService` (bez izmena nabavne cene; izmena koja je menjala samo nju se izostavlja sa strane) i `DashboardService` (vrednost zaliha je `null`). Izveštaji i uvozi su samo za admina i menadžera, pa ga ne koriste. Podešavanje menja admin (`PUT /api/account/company/purchase-prices`), a `/api/auth/me` vraća `canSeePurchasePrices` i `employeesSeePurchasePrices`. Migracija `AddEmployeesSeePurchasePrices` (podrazumevano isključeno). `PurchasePriceTests` proverava svaku ulogu i oba položaja podešavanja.

**`Stock/StockService.cs`**: `RecordAsync()` (transakcija, zaključavanje, kretanje i stanje zajedno; za korekciju je napomena obavezna), `GetHistoryAsync()` (najnovije prvo, sa imenom korisnika) i `GetSummaryAsync()` (koliko aktivnih artikala je ispod minimuma ili bez zaliha).

**`Items/ItemHistoryService.cs`**: istorija artikla: kretanja i izmene zajedno, najnovije prvo, sa filterom (`all`, `stock`, `changes`). Spajanje i paginacija rade se u bazi (`UNION ALL` samo nad ID-jevima i vremenom), a zatim se učitaju redovi te strane. `GetStockAsync(artikal, dana)` daje stanje za grafik (`GET /api/items/{id}/stock-history?days=30`): stanje na početku perioda, izračunato unazad od trenutnog (koje je uvek zbir svih kretanja), i stanje posle svakog kretanja u periodu. Dane ne računa server, nego pregledač, po vremenskoj zoni korisnika.

**`Dashboard/DashboardService.cs`**: pregled za Početnu u nekoliko upita: vrednost zaliha (aktivni artikli, pozitivno stanje × nabavna cena), broj aktivnih artikala, ispod minimuma i bez zaliha, pet artikala koje najhitnije treba naručiti (prvo bez zaliha, pa oni sa najmanjim delom minimuma) i šest poslednjih kretanja u firmi. `Setup` kaže koje je prve korake firma uradila (ima artikle, ima minimum, ima prodavnicu) za listu „Prvi koraci“. `OrdersWithUnlinked` je broj porudžbina sa nepovezanim proizvodima, za traku na Početnoj; uslov je jedan za Porudžbine, karticu prodavnice i Početnu (`Orders/UnlinkedOrders.WithUnlinkedLines`).

**`Items/ItemImageService.cs`**: `SetAsync` (prevelik fajl odbije pre čitanja, `item.image_too_large`; ono što nije slika `item.image_unsupported`, polje `file`), `RemoveAsync` i `GetAsync`. Adresa slike (`ItemService.OwnImageUrl`) sadrži vreme postavljanja (`?v=`), pa browser sme da je čuva zauvek, a nova slika se ipak odmah vidi.

**`Reports/ReportService.cs`**: izveštaji (SPEC 2.6), samo za aktivne artikle. **Prodato** je prodaja umanjena za povraćaj, pa se otkazana porudžbina (`Sale` pa `Return`) ne računa kao prodata; isto važi za „prodato 30 dana” u `ItemService`. `GetSummaryAsync`: vrednost zaliha, broj artikala na stanju bez nabavne cene (nisu u vrednosti), broj i vrednost robe koja stoji. `ListTopSellersAsync`: najviše prodato u poslednjih 30 dana (grupisanje kretanja po artiklu u SQL-u). `ListSlowMoversAsync`: na stanju, bez nijedne prodaje 60 dana; artikli dodati u tom periodu se preskaču jer nisu ni imali priliku da se prodaju. Prvo najviše uloženog novca, artikli bez cene na kraju, uz datum poslednje prodaje. `ListCategoryValuesAsync`: vrednost po kategoriji, artikli bez kategorije su jedna grupa. Liste imaju pretragu (naziv, šifra), filter po kategoriji i paginaciju.

**`Exports/ExportService.cs`**: podaci za izvoz (admin i menadžer): svi artikli, i neaktivni, sa trenutnim stanjem, i kretanja u periodu. Period su celi dani po beogradskom vremenu (od ponoći prvog do ponoći posle poslednjeg dana); kraj pre početka je `export.range_invalid`. Samo čita, a format fajla je posao Infrastructure.

**`Alerts/LowStockAlertService.cs`** i **`Tenants/LowStockAlert.cs`** (domen): email o artiklima koje treba naručiti (SPEC 2.5). Isti uslovi kao statusi u aplikaciji: aktivni artikli na minimumu ili ispod, ili bez zaliha, najhitniji prvi. `LowStockAlert` (jedan po firmi) pamti artikle koji su već bili u emailu i kad je poslat poslednji. `Check()` odlučuje: email ide kad je bar jedan artikal nov, najviše jednom dnevno i samo od 7 do 21 h po beogradskom vremenu. Artikal koji se oporavi se zaboravlja, pa ponovni pad opet izaziva email. Email se šalje pre čuvanja, pa neuspelo slanje ništa ne obeleži i sledeće pokretanje pokuša ponovo. `IAlertEmails` je interfejs ka Infrastructure (tekstovi, SMTP). Migracija `AddLowStockAlerts`.

**`Feedback/FeedbackService.cs`** i **`Feedback/FeedbackMessage.cs`**, **`FeedbackScreenshot.cs`** (domen): utisci korisnika (SPEC 11.10). `FeedbackMessage.Write()` je napisana poruka (predlog, problem, suvišno), a `Answer()` odgovor na pitanje u aplikaciji (`FeedbackPrompt`). Običan „Jeste” odmah je pročitan, pa ne ide u email ni u listu, samo se broji. Pitanje se odgovara jednom po korisniku; drugi odgovor se tiho preskače. Najviše 20 poruka po korisniku na sat. Slika ekrana je poseban red (ključ je poruka), da je liste nikad ne učitavaju, a tip se proverava po prvim bajtovima, kao kod slike artikla. Posle čuvanja `IBackgroundJobs.EmailFeedback` zakaže email vlasniku. Migracije `AddFeedback` i `AddFeedbackScreenshot`.

**`Alerts/ChannelFailureAlertService.cs`**: email kad prodavnica prestane da radi (SPEC 7.6). `SalesChannel.RecordFailure()` vraća `true` za neuspeh koji kanal prebaci u grešku, i tada usklađivanje ili slanje stanja zakaže `ChannelFailureEmailJob` (Hangfire ga ponavlja dok ne prođe). Servis šalje samo ako je kanal i dalje u grešci i vlasnik još nije obavešten (`NeedsErrorEmail`), pa ponovljen posao ne šalje dva puta. `MarkConnected()` briše `ErrorEmailedAt`, pa sledeći prekid opet šalje email. Neuspela provera koju je pokrenuo korisnik (`MarkFailed`) ne šalje email, jer korisnik grešku već vidi. Email kaže od kada prodavnica ne radi (beogradsko vreme) i razlog po kodu greške. Migracija `AddChannelErrorEmailedAt`.

**`Imports/CsvFile.cs`** (`CsvParser`): čita CSV onako kako ga snimaju tabele u Srbiji i regionu: UTF-8 ili Windows-1250 (srpski Excel), sa `;`, `,` ili tabom (prepoznaje se iz prvog reda), sa navodnicima i prelomima reda u ćeliji. Brojevi redova odgovaraju Excel-u (zaglavlje je red 1). `UsesDecimalComma`: fajl sa `;` koristi decimalni zarez.

**`Imports/ItemImportRules.cs`**: čista pravila uvoza, bez baze: `SuggestMapping()` (prepoznaje kolone po nazivima, na srpskom i engleskom, bez obzira na kvačice), `ParseUnit()` („kom.”, „komada”, „pcs” → kom), `ParseDecimal()` i `ReadRow()` (red → podaci artikla ili greške po polju). **Brojevi:** nedvosmisleni oblici rade uvek („12,5”, „1.284,50”); jedini dvosmisleni oblik, jedan separator i tačno tri cifre („2.000”), prati konvenciju fajla, pa je u srpskom fajlu „2.000” dve hiljade.

**`Imports/ItemImportService.cs`**: tri koraka sa istim fajlom: `Analyze()` (kolone, primer redova, predlog mapiranja), `PreviewAsync()` (spremno, greške, preskočeno, uz razlog po redu) i `ImportAsync()` (ponovi istu proveru, pa upiše sve u jednom `SaveChanges`). Redovi sa greškom i redovi čija šifra već postoji se preskaču; postojeći artikli se nikad ne menjaju. Početno stanje je korekcija sa izvorom `Csv` i napomenom „Početno stanje”. Najviše 5000 redova; Excel fajl (`.xlsx`) se prepozna po prvim bajtovima i dobija jasnu poruku.

**Izmene u `ItemService`**: pri pravljenju, izmeni, deaktivaciji i aktivaciji upisuje i zapis u dnevnik izmena, u istoj transakciji (ponovna deaktivacija već neaktivnog artikla ne pravi zapis). lista i jedan artikal sada dolaze sa stanjem, statusom, vrednošću (stanje × nabavna cena) i prodajom u poslednjih 30 dana, u jednom upitu. Lista ima i filter po statusu.

**`Common/ICredentialProtector.cs`**: `Protect()` i `Unprotect()` za tajne. Application zna samo za interfejs, a šifrovanje radi Infrastructure.

**`Channels/ISalesChannel.cs`**: ugovor sa prodavnicom (SPEC 5): `CheckConnectionAsync()` i `FetchProductsAsync()`, koji vraća proizvode koji imaju stanje (`ExternalProduct`): proste proizvode i varijacije, a varijabilni proizvod je samo njihova grupa. Čitanje porudžbina i slanje stanja dolaze u sledećim koracima. `ISalesChannelFactory` pravi klijenta za adresu i ključeve kanala. Kad prodavnica odbije zahtev, klijent baca `SalesChannelException` sa kodom koji frontend prevodi (`channel.unreachable`, `channel.unauthorized`, `channel.not_woocommerce`, `channel.unexpected_response`).

**`Channels/ChannelService.cs`**: povezivanje prodavnice.
- `ConnectWooCommerceAsync()`: proveri adresu (`channel.url_invalid`) i oblik ključeva (`ck_…`, `cs_…`; `channel.keys_invalid`), proveri da firma već nema prodavnicu (`channel.already_connected`), a zatim **pozove prodavnicu pre čuvanja**. Ako ključevi ne rade, ništa se ne upisuje. Ključevi se čuvaju šifrovani kao JSON, uz nasumičnu tajnu od 32 bajta za buduće webhookove.
- `RecheckAsync()`: ponovo pozove prodavnicu sa sačuvanim ključevima i upiše status.
- `GetSummaryAsync()`: brojke za karticu prodavnice (`GET /api/channels/{id}/summary`): povezani proizvodi, porudžbine sa nepovezanim proizvodima (isti uslov kao filter „Nepovezani“ na Porudžbinama), poslednja porudžbina koja je stigla i broj veza koje čekaju slanje stanja. Ne poziva prodavnicu.
- `ReplaceCredentialsAsync()`: novi ključevi se čuvaju samo ako ih prodavnica prihvati.
- Sva tri koraka idu kroz `SetUpShopAsync()`: provera ključeva, pa `EnsureWebhooksAsync()` (prodavnica šalje porudžbine na adresu ovog kanala, potpisane tajnom kanala). Ključevi samo za čitanje prođu proveru, ali ne mogu da naprave webhook, pa daju `channel.unauthorized`. Zato „Proveri vezu” popravlja i webhook koji je prodavnica isključila posle neuspelih isporuka. Kanal se pri povezivanju pravi pre poziva prodavnice (webhook mora da zna njegov ID), a čuva se tek kad prodavnica prihvati.
- `SalesChannelDto` nema ključeve: API ih prima, ali ih nikad ne vraća.
- **Povezivanje bez ključeva (wc-auth, SPEC 7.1)**, u tri koraka. `StartWooCommerceAuthorizationAsync()` proveri adresu i da firma nema prodavnicu, obriše ranije započeto povezivanje i napravi `ShopAuthorization`, pa vrati adresu stranice za odobrenje u prodavnici (`{prodavnica}/wc-auth/v1/authorize` sa `app_name=Lagerko`, `scope=read_write`, tokenom kao `user_id`, `return_url` i `callback_url`). Kad vlasnik odobri, prodavnica sama pošalje ključeve na `callback_url`, a `ReceiveWooCommerceKeysAsync()` ih sačuva šifrovane (jednom, dok povezivanje važi). Zatim prodavnica vrati korisnika na `/channels?authorization={id}&success=1`, a `CompleteWooCommerceAuthorizationAsync()` uradi isto što i ručno povezivanje (provera ključeva, webhookovi, čuvanje) i u istom čuvanju obriše povezivanje. Ako prodavnica odbije ključeve, povezivanje ostaje, pa korisnik može da pokuša ponovo. Ručni unos ključeva i dalje postoji, za prodavnice u kojima sigurnosni dodatak blokira `wc-auth`.

**`Channels/ProductImportRules.cs`**: čista pravila uvoza proizvoda, bez baze. `Classify()` svaki proizvod svrsta u jedno od: već povezan (`Linked`), postoji artikal sa istom šifrom (`Match`), nov (`New`) ili preskočen (`Skipped`, uz kod: `channel.product_no_sku`, `channel.product_sku_too_long`, `channel.product_sku_duplicate` kad više proizvoda ima istu šifru, npr. varijacije koje nasleđuju šifru roditelja, i `channel.product_item_linked` kad je artikal sa tom šifrom već povezan sa drugim proizvodom). Šifra se poredi tačno (posle `Trim`), kao i jedinstvenost šifre u bazi. Tu su i pravila za vrednosti novog artikla: naziv se skraćuje na dužinu polja, cena na 2 decimale (negativna se odbacuje), stanje na 3 decimale.

**`Channels/ProductImportService.cs`**: uvoz proizvoda u dva koraka, kao CSV uvoz bez stanja na serveru:
- `PreviewAsync()`: pročita prodavnicu i vrati šta bi se desilo (povezivanje, novi proizvodi sa cenom i stanjem, preskočeni sa razlogom). Ništa ne upisuje.
- `ImportAsync()`: ponovo pročita prodavnicu, poveže sve proizvode čija šifra postoji i napravi samo nove proizvode koje je korisnik izabrao (`createExternalIds`). Novi artikal dobija naziv, šifru, kategoriju, grupu, prodajnu cenu i nabavnu cenu („Cost of goods sold”, SPEC 7.2) iz prodavnice, jedinicu `kom` i minimalnu zalihu 0, a stanje iz prodavnice postaje početno stanje (korekcija sa izvorom `WooCommerce` i napomenom „Početno stanje”). **Postojeći artikli se nikad ne menjaju**, samo se povežu. Sve ide u jednom `SaveChanges`.
- Najviše 5000 proizvoda (`channel.too_many_products`). Greška prodavnice se vraća kao kod, isto kao pri povezivanju.

**`Channels/SalesChannelFactoryExtensions.cs`**: `Create(channel, protector)` pravi klijenta za sačuvanu prodavnicu, a ključeve dešifruje samo za taj poziv.

**`ShopOrder` i `ShopOrderLine`** (u `Channels/ISalesChannel.cs`): porudžbina kako je pročita webhook ili usklađivanje: broj, status, vreme nastanka i izmene i stavke (ID proizvoda ili varijacije i količina). Ime nije `ExternalOrder`, da se ne bi mešalo sa entitetom.

**`Channels/ISalesChannel.cs`, dopune za webhookove**: `EnsureWebhooksAsync(adresa, tajna)` u ugovoru sa prodavnicom; `IShopOrderReader` čita porudžbinu iz tela webhooka u formatu prodavnice (implementacija je u Infrastructure, jer zna WooCommerce JSON); `WebhookSettings` je javna adresa aplikacije (`Webhooks:BaseUrl`) i od nje pravi adresu za isporuku `{BaseUrl}/webhooks/woo/{channelId}`.

**`Common/IBackgroundJobs.cs`**: zakazivanje pozadinskih poslova. Svaki posao dobija firmu kao parametar, jer nema prijavljenog korisnika (SPEC 3.3). Application ne zna za Hangfire.

**`Webhooks/WebhookService.cs`**:
- `ReceiveAsync()`: proveri potpis (`IsSignedBy`: base64(HMAC-SHA256(telo, tajna)), poređenje u konstantnom vremenu, pa vreme odgovora ne otkriva koliko je lažni potpis bio blizu). Teme osim `order.created` i `order.updated` i tela koja nisu porudžbina vraćaju `Ignored`, na šta kontroler odgovara 200 da prodavnica ne bi isključila webhook. Porudžbina se upiše kao `WebhookEvent` i zakaže se posao. **Čuva se samo pročitana porudžbina (`ShopOrder` kao JSON), nikad telo isporuke**, u kome su ime, adresa, telefon i email kupca.
- `ProcessAsync()`: pozove `OrderService` i označi događaj kao obrađen. Već obrađen događaj preskače.
- `DeleteExpiredAsync()`: briše događaje svih firmi starije od 30 dana (`Retention`, SPEC 8). Zove ga dnevni posao, bez postavljene firme.
- `RecordFailureAsync()`: upiše razlog greške na događaj.

**`Orders/OrderListService.cs`**: lista porudžbina za ekran „Porudžbine” (`ListAsync`), iz prodavnica i ručnih zajedno (`Source`; ručna nema `ChannelId` ni `ShopUrl`, a ima `Reference` i `Note`). `GetAsync(id)` vraća jednu porudžbinu u istom obliku, kao odgovor na pravljenje i promenu statusa. Pretraga po broju (i sa `#`), referenci ili nazivu proizvoda, filter po statusu prodavnice i „samo sa nepovezanim proizvodima”, najnovije prvo (`PlacedAt`), sa paginacijom. Svaka porudžbina nosi stavke koje sada traži (uklonjene se izostavljaju) i da li u svom statusu skida robu (`TakesStock`, iz `ExternalOrder.ActiveStatuses`). Stavka ima stanje (`OrderLineState`): `Linked` (skida sa artikla), `Unlinked` (proizvod nije povezan, korisnik treba da ga poveže) i `LinkedAfterOrder` (proizvod je povezan posle porudžbine, pa po pravilu iz `OrderService` ne skida robu; nije greška i ne broji se kao nepovezan). Zato se nepovezanost računa iz trenutnih veza (`ItemChannelMappings`), a ne samo iz `ItemId` stavke. Artikal stavke je ugnežđen objekat (`OrderLineItemDto`): sa poljem `Unit?` direktno na stavci, generator OpenAPI-ja bi `Unit` označio kao nullable u celom klijentu, pa i kod artikala.

**`Orders/OrderSyncService.cs`**: usklađivanje (SPEC 7.4). WooCommerce ne šalje ponovo webhook koji nije uspeo da isporuči, pa bi porudžbina iz vremena kad aplikacija nije radila zauvek ostala nepromenjena na stanju. `SyncAsync(channelId)` pita prodavnicu za porudžbine izmenjene od početka prethodnog usklađivanja minus 10 minuta (`Overlap`: prodavnica može imati sat koji kasni, a porudžbina sačuvana baš dok je prethodno usklađivanje čitalo bi se inače izgubila) i svaku propusti kroz `OrderService`. Ponovljena porudžbina ne menja ništa, pa preklapanje ne smeta. Prvo usklađivanje kreće od povezivanja: starije porudžbine su već u stanju preuzetom pri uvozu. Na kraju upiše početak kao `LastSyncedAt` (`SalesChannel.MarkSynced`, koji ne vraća vreme unazad ako stariji posao završi posle novijeg). Ako prodavnica ne odgovori, zabeleži neuspeh na kanalu (`RecordFailure`), baca `SalesChannelException` i `LastSyncedAt` ostaje, pa sledeće usklađivanje traži iste porudžbine. Kad prodavnica odgovori, kanal je ponovo `Connected`.

**Barkod i razlike iz prodavnice:** `WooCommerceClient` čita i `global_unique_id` (WooCommerce 9.2+, „GTIN, UPC, EAN ili ISBN“), koji novi artikli dobijaju kao barkod. Predugačak barkod se preskače (`ProductImportRules.Barcode`), jer bi skraćen bio pogrešan. Za povezane artikle (i one koji se sada povezuju) `ProductImportRules.Differences` poredi naziv, barkod, kategoriju i cene sa proizvodom; pregled ih vraća u `Updates`, sa oznakom da li popunjavaju prazno polje (`FillsEmpty`, unapred izabrano u aplikaciji) i da li se cena menja više nego dvostruko (`LargeChange`). Uvoz prima izabrana polja (`ApplyUpdates`), ponovo ih poredi sa prodavnicom i menja samo ona koja se i dalje razlikuju, kroz `Item.Update`, upisano u istoriju artikla.

**Skeniranje u brzoj pretrazi (proba):** `web/src/lib/barcodeDetector.ts` koristi čitač pregledača (`BarcodeDetector`) kad čita EAN-13, a inače paket `barcode-detector` (ZXing u WebAssembly). Paket se učitava tek kad se kamera otvori, a njegov `.wasm` dolazi iz build-a aplikacije, nikad sa CDN-a. Kamera traži bezbednu stranicu (https ili localhost). Uklanjanje probe: `BarcodeScanner.tsx`, `barcodeDetector.ts`, dugme u `QuickSearch.tsx` i paket `barcode-detector`.

**`Channels/StockPushService.cs`**: slanje stanja u prodavnicu (SPEC 7.5): aplikacija je izvor istine, a prodavnica samo prikazuje. Tri koraka:
- `MarkChangedAsync(artikli)`: pre `SaveChanges`, u istoj transakciji kao kretanje, označi veze tih artikala (`MarkStockChanged`) i vrati prodavnice kojima treba slati. Zovu ga `StockService.RecordAsync` i `OrderService.ProcessAsync` (prodavnica je za porudžbinu već sama promenila stanje, ali slanje našeg ih drži istim i ispravi ako su se razišli). `ProductImportService` direktno označi veze sa **postojećim** artiklima, jer oni zadržavaju svoje stanje i prodavnica ga preuzima; novi artikli imaju stanje prodavnice, pa se ne šalju. CSV uvoz pravi samo nove, nepovezane artikle.
- `Schedule(prodavnice)`: **posle** commit-a zakaže posao, da bi posao video oznake.
- `PushAsync(channelId)`: jednim upitom pročita označene veze sa trenutnim stanjem, pošalje ih i skine oznake. Oznaka se skida uslovno (`ExecuteUpdateAsync ... WHERE StockChangedAt = pročitana vrednost`), pa promena koja stigne dok se šalje ostaje označena i ide sledeći put. Stanje koje se u celim jedinicama nije promenilo (2,5 → 2,3 kg) se ne šalje, samo se oznaka skine. Proizvod koji prodavnica odbije (npr. obrisan u prodavnici) ostaje označen. Ako prodavnica ne odgovori, sve oznake ostaju, a neuspeh se beleži na kanalu (`RecordFailure`); kad odgovori, kanal je ponovo `Connected` (odbijen proizvod nije kvar veze).
- `GetItemStatusAsync(artikal)`: sa koliko je prodavnica artikal povezan i da li neka oznaka još stoji (`ItemShopStockDto`). Služi detalju artikla (`GET /api/items/{id}/shop-stock`), koji pita ponovo na 5 s dok nešto čeka slanje, pa prikazuje samo stvarno stanje slanja.

Zašto oznake, a ne slanje „onoga što se promenilo” iz samog posla: posao uvek šalje **trenutno** stanje, pa redosled i broj poslova nisu bitni. Dva posla jedan za drugim su bezopasna: drugi ne nađe ništa. Ništa se ne šalje za proizvode čije se stanje nije menjalo, pa povezivanje ne uključuje praćenje stanja u prodavnici samo od sebe za proizvode koje vlasnik nije dirao.

**`Orders/OrderService.cs`**: `ProcessAsync(channelId, porudžbina)` u jednoj transakciji zaključa porudžbinu, poveže stavke sa artiklima preko `ItemChannelMappings` te prodavnice (**samo ako je veza starija od porudžbine**: stanje artikla u trenutku povezivanja već ne sadrži tu porudžbinu, jer je preuzeto iz prodavnice pri uvozu ili ga je korisnik sam izbrojao; bez ovog pravila bi stara porudžbina koja se kasnije promeni, npr. „processing” → „completed”, skinula robu drugi put. Vreme nastanka je po satu prodavnice, a vreme veze po našem, pa porudžbina napravljena u minutima oko uvoza može da ispadne na pogrešnu stranu), pozove `ExternalOrder.Apply()` i za svaku razliku upiše `Sale` ili `Return` (izvor `WooCommerce`, `ExternalRef` = broj porudžbine, vreme = vreme izmene porudžbine, bez korisnika) i ažurira stanje. Stanja artikala zaključava uvek istim redom (po ID-ju), da se dve porudžbine sa istim artiklima ne bi zaglavile (deadlock). Vraća `ProcessOrderResult`: da li je događaj zanemaren kao stariji, broj kretanja i broj nepovezanih stavki. Firma mora biti postavljena pre poziva; tuđi kanal baca izuzetak. Pozivaju ga posao za webhook i usklađivanje.

**`Orders/OrderMovements.cs`**: zajednički deo `OrderService` i `ManualOrderService`: za svaku promenu iz porudžbine upiše `Sale` ili `Return` i ažurira stanje, zaključavajući artikle uvek istim redom. Vraća artikle koji su se promenili, za slanje stanja.

**`Orders/ManualOrderService.cs`** (SPEC 11.5): `CreateAsync` proveri stavke (bar jedna, najviše 100, pozitivne količine sa najviše tri decimale, artikli firme: `order.item_not_found` sa poljem `lines[i].itemId`), u transakciji uzme sledeći broj (`NextManualOrderNumberAsync`), napravi porudžbinu i upiše kretanja (izvor `Manual`, korisnik, `ExternalRef` = broj). `SetStatusAsync` zaključa porudžbinu (`LockExternalOrderAsync`) i otkaže je ili ponovo potvrdi; porudžbina iz prodavnice daje `order.not_manual`. Stanje sme u minus, kao kod ručne prodaje. Posle oba se stanje šalje u prodavnice (`StockPushService`), kao posle svakog kretanja. Ručna porudžbina se nikad ne šalje u prodavnicu.

**`Receipts/ReceiptService.cs`**: `CreateAsync` proveri prijem (dobavljač, 1–200 stavki, količine, cene sa najviše dve decimale; zaposleni bez prava na cene ne sme da pošalje ni cenu ni izmenu cene: `item.purchase_price_not_allowed` na `lines[i].unitPrice`) i artikle firme (`receipt.item_not_found`). Isti dokument istog dobavljača koji je već proknjižen daje `receipt.duplicate_document` sa `postedAt`, osim kad je `AllowDuplicate` (npr. druga isporuka po istoj fakturi). U jednoj transakciji pravi prijem, `Receipt` kretanje po stavci (napomena = dobavljač, `ExternalRef` = broj dokumenta, izvor `Manual`), menja izabrane nabavne cene (poslednja stavka artikla odlučuje) sa upisom u istoriju i označi artikle za slanje stanja. `ListAsync` (pretraga po dobavljaču ili broju dokumenta, najnoviji prvi) i `GetAsync` vraćaju prijem sa stavkama; cene i ukupna vrednost su `null` za korisnika koji ne vidi nabavne cene.

### Zalihe.Infrastructure

**`Platform/PlatformStatsService.cs`**: brojevi o svim firmama za stranicu „Platforma” (SPEC 11.8). Uz `PlatformFeedbackService` jedino mesto koje za osobu čita preko svih firmi, pa samo ta dva servisa gase tenant filtere (`IgnoreQueryFilters`). Ovaj vraća samo brojeve i datume. Pristup čuva polisa `Policies.PlatformOwner`, koja email iz cookie-ja poredi sa konfiguracijom.

**`Platform/PlatformOptions.cs`** i **`NewRegistrationEmailJob`**: vlasnik platforme (SPEC 11.8) je u konfiguraciji, jer je admin svako ko registruje firmu. `AccountService.RegisterAsync` posle commita zakaže posao sa ID-jevima, a `AlertEmails.SendNewRegistrationAsync` napiše email. Hangfire ponavlja posao ako slanje ne uspe.

**`Platform/PlatformFeedbackService.cs`** i **`FeedbackEmailJob`**: kartica „Utisci” na Platformi (SPEC 11.10): brojke, lista sa filterom po statusu i promena statusa. „Urađeno” briše sliku ekrana, jer može da prikaže podatke firme. Promena statusa tuđe firme prolazi kroz `SaveChanges`, jer provera firme važi samo za nove redove. `FeedbackEmailJob` dobija samo ID-jeve, a `AlertEmails.SendFeedbackAsync` piše email na srpskom; slika ne ide u email, samo napomena da postoji, a email korisnika samo ako je dozvolio kontakt.

**`Identity/User.cs`**: korisnik. Nasleđuje `IdentityUser<Guid>`, pa dobija email, hash lozinke, zaključavanje i ostalo što Identity nudi, i dodaje `TenantId` (kojoj firmi pripada) i `Language`. `<Guid>` znači da je ključ GUID, a ne string.

**`Persistence/AppDbContext.cs`**: veza sa bazom.
- Nasleđuje `IdentityDbContext`, pa automatski dobija Identity tabele (`AspNetUsers` i ostale).
- `DbSet<Tenant> Tenants`: tabela firmi.
- `OnModelCreating`: opisuje šemu: dužine kolona, strani ključ korisnik → firma i indeks na `TenantId`. `OnDelete(Restrict)` sprečava brisanje firme koja ima korisnike.
- Ovde su i **global query filteri** za `TenantId` (vidi „Izmene u `AppDbContext.cs`” niže).

**`Identity/UserDirectory.cs`**: imena korisnika za istoriju kretanja. Korisnici nemaju global query filter, pa je ovo jedino mesto koje ih izričito ograničava na trenutnu firmu.

**`Email/`**: `SmtpEmailSender` šalje preko MailKit-a na server iz sekcije `Email` (lokalno Mailpit, `localhost:1025`, sanduče na `localhost:8025`; u produkciji pravi SMTP). `AlertEmails` piše email za svakog korisnika firme na njegovom jeziku: tekstovi su u `AlertEmailTexts.resx` (srpski, podrazumevani) i `AlertEmailTexts.en.resx`, a brojevi u formatu tog jezika. HTML ima boje upisane direktno (email ne zna za CSS promenljive) iz svetle teme, plus običan tekst za klijente bez HTML-a. `Email:AppUrl` je adresa za link „Otvori u Zalihama”.

**Dnevnik izmena u `AppDbContext.cs`**: tabela `ItemChanges`, a promenjena polja su jedan JSON dokument po zapisu (`jsonb`). Migracija `AddItemChanges` postojećim artiklima dodaje zapis „napravljen” sa njihovim datumom, bez korisnika.

**Kretanja u `AppDbContext.cs`**: tabele `StockMovements` (indeksi za istoriju po artiklu i prodaju po periodu) i `StockLevels` (ključ je `ItemId`, `RowVersion` mapiran na `xmin`), plus `LockStockLevelAsync()` sa `SELECT *, xmin … FOR UPDATE`. Migracija `AddStockMovements` postojećim artiklima dodaje stanje 0.

**`Tenancy/TenantContext.cs`**: implementacija `ITenantContext`, jedna po zahtevu (scoped). `Set()` odbija da promeni već postavljenu firmu.

**`Identity/AppClaims.cs`**: `AppClaimsPrincipalFactory` dodaje claim `tenant_id` i ulogu (standardni `ClaimTypes.Role`, npr. `Manager`) u cookie pri prijavi. Cookie se proverava jednom u minutu (`SecurityStampValidatorOptions.ValidationInterval` u `IdentitySetup`), i tada se claimovi ponovo prave iz korisnika, pa promenjena uloga važi bez ponovne prijave.

**Uloge** (SPEC 11.2): `Users/UserRole.cs` u domenu (`Admin`, `Manager`, `Employee`), `User.Role` i `Invitation.Role` (tekst u bazi). Registracija daje `Admin`, a prihvatanje poziva ulogu iz poziva. `InvitationService.ChangeRoleAsync` menja ulogu korisniku iste firme; poslednji admin ne može da postane nešto drugo (`user.last_admin`), a promene u jednoj firmi idu jedna za drugom (zaključava se red firme, `SELECT … FOR UPDATE`), pa dva admina ne mogu istovremeno da skinu jedan drugog. Migracija `AddUserRoles` postojećim korisnicima i pozivima daje `Admin`.

**Izmene u `AppDbContext.cs`** (artikli i izolacija firmi):
- `Items` sa dužinama kolona, preciznošću decimala, jedinstvenim indeksom `(TenantId, Sku)` i indeksom `(TenantId, Name)` za sortiranje.
- `Unit` se čuva kao tekst (`"kom"`), da bi baza bila čitljiva i u SQL alatu.
- `ApplyTenantFilters()` prolazi kroz sve entitete i svakom koji implementira `ITenantOwned` dodaje `HasQueryFilter(e => e.TenantId == CurrentTenantId)`. EF `CurrentTenantId` čita pri svakom upitu, pa svaki zahtev vidi svoju firmu.
- `EnsureNewDataBelongsToCurrentTenant()` je poslednja odbrana: pri `SaveChanges` proverava da nijedan novi podatak nema tuđi `TenantId`.

**`Persistence/Migrations/`**: generisani fajlovi, ne pišu se ručno.
- `..._Initial.cs`: `Up()` pravi tabele, a `Down()` ih briše.
- `AppDbContextModelSnapshot.cs`: EF-ova slika trenutnog modela. Pri sledećoj migraciji EF poredi model sa ovom slikom i generiše samo razliku.

Nova migracija i primena:

```bash
dotnet ef migrations add NazivPromene -p src/Zalihe.Infrastructure -s src/Zalihe.Web -o Persistence/Migrations
dotnet ef database update -p src/Zalihe.Infrastructure -s src/Zalihe.Web
```

**`Identity/AccountService.cs`**: registracija.
- `RegisterCommand` i `RegistrationResult`: ulaz i izlaz. Rezultat nosi ili korisnika ili listu grešaka. Greške pri unosu su očekivane, pa se vraćaju kao rezultat, a ne bacaju kao izuzeci. Izuzetak je za ono što ne bi smelo da se desi.
- `StartRegistrationAsync()`: proverava jezik, adresu i lozinku (validatori `UserManager`-a), pa u transakciji čuva `PendingRegistration` i šalje kod. Ako slanje ne uspe, transakcija se poništava. Firma i korisnik još ne postoje.
- `ConfirmRegistrationAsync()`: nađe registraciju po tokenu i zaključa red (`FOR UPDATE`), pa istovremena pogađanja ne mogu da pređu limit pokušaja. Tačan kod u istoj **transakciji** pravi `Tenant` i korisnika, sa već heširanom lozinkom iz registracije, i briše `PendingRegistration`. Ako `userManager.CreateAsync` ne uspe, `await using` zatvara transakciju bez commita, pa se firma **poništava**.
- `ResendRegistrationCodeAsync()`: nov kod za isti token. Pravila (rokovi, pokušaji, limit kodova) su u domenu, u `Users/PendingRegistration.cs`. Posao `RegistrationCleanupJob` briše nedovršene registracije posle 24 sata. Migracija `AddPendingRegistrations`.

**Podešavanja u `AccountService.cs`**: `RenameCompanyAsync` (`Tenant.Rename`, ista pravila kao pri registraciji), `UpdateProfileAsync` (ime i jezik) i `ChangePasswordAsync`. Pogrešna trenutna lozinka je `auth.wrong_password` na polju `currentPassword`, a pravila za novu (npr. dužina) idu na `newPassword`.

**Pozivi** (`Users/Invitation.cs` u domenu, `Identity/InvitationService.cs`): link nosi slučajan token od 256 bita, a u bazi je samo njegov SHA-256, pa curenje baze ne daje linkove koji rade. Poziv važi 7 dana i koristi se jednom; ponovni poziv na istu adresu (jedan po adresi u firmi) daje nov token i novu nedelju (`Renew`). Email ide pre čuvanja, pa server za poštu koji ne radi (503, `email.unavailable`) ne ostavlja poziv koji niko nije dobio. Email je na jeziku onog ko poziva. `GetByTokenAsync` i `AccountService.AcceptInvitationAsync` traže poziv po tokenu kroz sve firme (pozvani još nema firmu), kao `FindChannelTenantAsync` za webhookove; ništa drugo ne sme. Prihvatanje u jednoj transakciji pravi korisnika u firmi poziva i iskoristi poziv. Migracija `AddInvitations`.

  Bez transakcije bi posle neuspele potvrde ostajale firme bez korisnika. Ovo radi zato što `UserManager` koristi isti `DbContext` (isti scope), pa je u istoj transakciji.
- `GetTenantAsync()`: učitava firmu, koristi je `me` endpoint.
- `MapIdentityError()`: prevodi Identity kodove (`DuplicateEmail`, `PasswordTooShort`) u kodove aplikacije (`auth.email_taken`, `auth.password_too_short` sa `min`). `switch` izraz sa šablonima: poznati slučajevi eksplicitno, sve ostale greške lozinke kao `auth.password_*`, sve ostalo kao `auth.*`.
- `ToSnakeCase()` i `[GeneratedRegex]`: pretvara `PasswordRequiresDigit` u `password_requires_digit`. `GeneratedRegex` pravi regex pri kompajliranju, što je brže, i zato je klasa `partial`.

**`DependencyInjection.cs`**: `AddInfrastructure()` registruje sve iz ovog sloja u DI kontejner (`DbContext`, `AccountService`). Web samo pozove jednu metodu i ne mora da zna detalje.
- Connection string se čita **lenjo** (`(sp, options) => ...`), kad se `DbContext` prvi put zatraži, a ne pri pokretanju. Tako testovi stignu da podmetnu adresu svoje test baze.
- `AddScoped`: jedna instanca po HTTP zahtevu. To je pravilo za sve što koristi `DbContext`.

**`Security/DataProtectionCredentialProtector.cs`**: šifrovanje tajni preko ASP.NET Data Protection, sa sopstvenom namenom (`Zalihe.SalesChannels.Secrets.v1`), pa se ovi podaci ne mogu dešifrovati ključem za nešto drugo (npr. cookie). Ključevi za šifrovanje su lokalno u korisničkom profilu, a na serveru u folderu iz podešavanja `DataProtection:KeysPath`. **Ako se ti ključevi izgube, sačuvani API ključevi prodavnica više ne mogu da se pročitaju**, pa folder na serveru mora da ima rezervnu kopiju.

**`Channels/WooCommerce/WooCommerceClient.cs`**: WooCommerce REST API (`/wp-json/wc/v3`). Ključevi idu kao Basic autentifikacija. Provera veze traži jedan proizvod i odgovore prevodi u kodove: nema mreže ili istekne vreme → `unreachable`, 401/403 → `unauthorized`, 404 → `not_woocommerce`, a sve ostalo, uključujući HTML stranicu sigurnosnog dodatka umesto JSON-a, → `unexpected_response`. `SalesChannelFactory` u istom fajlu pravi klijenta preko imenovanog `HttpClient`-a „WooCommerce” (20 s, `User-Agent: Zalihe/1.0`).

Slike: proizvod šalje `images` (uzima se prva), a varijacija `image`; varijacija bez svoje slike dobija sliku proizvoda (WooCommerce je obično i sam tako vrati).
- `FetchProductsAsync()` čita `/products` po 100 (`per_page=100&page=N`, dok strana nije puna), a za svaki varijabilni proizvod i `/products/{id}/variations`. `_fields` traži samo potrebna polja. Naziv varijacije je naziv proizvoda sa opcijama („Majica basic – M, Siva”), a grupa je naziv proizvoda. Grupisani i spoljni proizvodi nemaju sopstveno stanje i preskaču se. Cena je `regular_price` (tekst, npr. `"1250.00"`), a ako je nema, `price`. `stock_quantity` je `null` kad prodavnica ne prati stanje. Kategorija je prva kategorija proizvoda, osim WooCommerce-ove podrazumevane „Uncategorized” (slug `uncategorized`). HTML entiteti u nazivima se dekodiraju (`&amp;` → `&`). Polje neočekivanog tipa daje `unexpected_response`, nikad 500.

**Uvoz proizvoda u `AppDbContext.cs`**: tabela `ItemChannelMappings` sa jedinstvenim indeksima iz `ItemChannelMapping`, migracija `AddItemChannelMappings`.

**`Channels/WooCommerce/WooCommerceClient.cs`, webhookovi**: `EnsureWebhooksAsync()` pročita postojeće webhookove (`GET /webhooks`), pa za `order.created` i `order.updated` napravi webhook koji nedostaje (`POST`) ili ažurira postojeći sa istom adresom (`PUT`, status `active` i tajna). Webhookovi ovog kanala na staroj adresi (ista putanja `/webhooks/woo/{id}`, drugi domen, npr. posle selidbe aplikacije) se brišu, ali tek kad novi postoje. Tuđi webhookovi se ne diraju. Pri pravljenju webhooka WooCommerce odmah pošalje „ping” na adresu.

**`Channels/WooCommerce/WooCommerceOrderReader.cs`**: čita porudžbinu iz WooCommerce JSON-a: `id`, `status`, `date_created_gmt` i `date_modified_gmt` (UTC bez oznake zone) i stavke. Proizvod stavke je `variation_id` ako postoji, inače `product_id`; stavka obrisanog proizvoda (`product_id: 0`) se preskače. Polja kupca se ne čitaju uopšte. Koristi ga i usklađivanje.

**`Channels/WooCommerce/WooCommerceClient.cs`, usklađivanje**: `FetchOrdersModifiedSinceAsync(od)` čita `GET /orders?modified_after=…&dates_are_gmt=true&status=any&orderby=modified&order=asc`, stranu po stranu. `status=any` su svi statusi osim kante. `_fields=id,status,date_created_gmt,date_modified_gmt,line_items` znači da prodavnica **ni ne pošalje** podatke kupca (provereno na lokalnoj prodavnici preko HTTP-a; interni WordPress poziv `_fields` zanemaruje).

**`Channels/WooCommerce/WooCommerceClient.cs`, slanje stanja**: `UpdateStockAsync()` šalje proste proizvode na `POST /products/batch`, a varijacije na `POST /products/{roditelj}/variations/batch`, najviše 100 po zahtevu, sa `manage_stock: true` i `stock_quantity`. WooCommerce odgovara za svaki proizvod posebno: prihvaćen ima ID, a odbijen polje `error` (npr. `woocommerce_rest_product_variation_invalid_id`), pa metoda vraća samo prihvaćene ID-jeve. Oblik odgovora je proveren na lokalnoj prodavnici.

**`Jobs/HangfireBackgroundJobs.cs`**: `HangfireBackgroundJobs` zakazuje poslove, a `WebhookEventJob` postavi firmu i obradi događaj. Hangfire svaki posao pokreće u sopstvenom DI scope-u. Ako obrada padne, razlog se upiše na događaj iz **novog** scope-a (stari može da drži napola urađene izmene), a izuzetak se baci ponovo, pa Hangfire pokuša kasnije, sa sve dužim pauzama (podrazumevano 10 pokušaja).

**`Jobs/HangfireBackgroundJobs.cs`, slanje stanja**: `PushStock(firma, kanal)` zakaže `StockPushJob` posle `Jobs:StockPushDelaySeconds` (30 s u `appsettings.json`). Svaka promena zakaže svoj posao; prvi pošalje sve što se do tada promenilo (više stavki porudžbine ili niz brzih prijema ide u istom zahtevu), a ostali nađu malo ili ništa. Prazna vrednost isključuje slanje: integracioni testovi tako rade, jer bi inače svaka promena stanja u svakom testu u pozadini zvala lažnu prodavnicu usred drugih testova. Posao ima 5 ponovnih pokušaja.

**`Jobs/RecurringJobs.cs`**: poslovi po rasporedu, koje `Program.cs` upiše u Hangfire pri pokretanju (`ScheduleRecurringJobs`). Raspored je cron izraz iz `Jobs` u `appsettings.json`: `OrderSyncCron` (svakih 15 minuta) i `WebhookCleanupCron` (svakog dana u 3:30 UTC). Prazna vrednost briše posao; integracioni testovi tako isključe oba, da se usred testa ne bi pokrenulo usklađivanje svih test prodavnica. `OrderSyncJob.ScheduleAllAsync` pročita prodavnice svih firmi (`ListAllChannelsAsync`) i za svaku zakaže poseban posao `SyncChannelAsync(firma, kanal)`, pa spora ili pokvarena prodavnica ne zadržava ostale. Oba nemaju ponovne pokušaje (`AutomaticRetry(Attempts = 0)`): ponovni pokušaj je sledeće usklađivanje, koje kreće od poslednjeg uspešnog. Kad usklađivanje upiše kretanja, to se loguje, jer znači da su webhookovi nešto propustili. `WebhookCleanupJob` briše stare događaje. `LowStockAlertJob` (`LowStockAlertCron`, svakog sata u :05) za svaku firmu (`ListAllTenantIdsAsync`) zakaže `RunAsync`, a servis odluči da li je email na redu; većina pokretanja ne pošalje ništa.

**Hangfire u `DependencyInjection.cs`**: poslovi se čuvaju u istoj bazi, u šemi `hangfire`, koju Hangfire sam napravi. `EnableLongPolling` (Postgres LISTEN/NOTIFY) pokreće nov posao odmah, umesto na sledećoj proveri (podrazumevano na 15 s). Server za poslove radi u istom procesu kao API. `WebhookSettings` se čita iz `Webhooks:BaseUrl`; bez te vrednosti povezivanje prodavnice namerno pada (500), da se podešavanje u produkciji ne bi prećutno zaboravilo.

**Webhookovi u `AppDbContext.cs`**: tabela `WebhookEvents` (`Payload` je `jsonb`, indeks po `ReceivedAt` za brisanje posle 30 dana), migracija `AddWebhookEvents`. Samo tri metode prelaze granicu firmi, i sve su u `IAppDbContext`, da se vide na jednom mestu. `FindChannelTenantAsync()`: webhook zna samo ID prodavnice, pa se firma čita iz kanala bez filtera, i odmah zatim postavlja. `ListAllChannelsAsync()`: usklađivanje zakazuje posao za svaku prodavnicu. `DeleteWebhookEventsReceivedBeforeAsync()`: brisanje starih događaja (`ExecuteDeleteAsync`, jedan `DELETE` bez učitavanja).

**Porudžbine u `AppDbContext.cs`**: tabele `ExternalOrders` (jedinstven indeks `(ChannelId, ExternalId)`) i `ExternalOrderLines` (jedinstven indeks `(ExternalOrderId, ExternalProductId)`), migracija `AddExternalOrders`. ID stavke je `ValueGeneratedNever`: stavku pravi domen sa već postavljenim ID-jem, pa EF novu stavku na učitanoj porudžbini upiše kao novi red, a ne kao izmenu. `LockOrAddExternalOrderAsync()` prvo upiše porudžbinu ako je nema (`INSERT … ON CONFLICT DO NOTHING`, uz ručnu proveru firme, jer sirov SQL zaobilazi proveru u `SaveChanges`), zatim zaključa red porudžbine (`FOR UPDATE`) i posebnim upitom učita stavke. Kad bi stavke bile u istom upitu, upit koji je čekao na zaključavanje bi ih čitao onakve kakve su bile pre čekanja i primenio istu razliku dvaput. Tu grešku je otkrio test `Process_ConcurrentEventsForStoredOrder_AppliesTheDifferenceOnce`. Migracija `AddOrderListDetails` dodaje `PlacedAt` (postojećim porudžbinama upisuje vreme kad su stigle, jer pravo vreme nije bilo sačuvano), naziv stavke i indeks `(TenantId, PlacedAt)` za listu.

**Ručne porudžbine u `AppDbContext.cs`**, migracija `AddManualOrders`: kolone `Source` (postojeće porudžbine dobijaju `WooCommerce`), `Reference` i `Note`, `ChannelId` sme da bude prazan, a brojevi ručnih porudžbina su jedinstveni u firmi preko indeksa `(TenantId, ExternalId)` samo za redove bez prodavnice (u Postgres-u se dva `NULL` ne sudaraju, pa postojeći indeks `(ChannelId, ExternalId)` ne bi bio dovoljan). `NextManualOrderNumberAsync()` je jedan `UPDATE … RETURNING` nad redom firme: red ostaje zaključan do kraja transakcije, pa dve istovremene porudžbine dobiju različite brojeve, a poništena porudžbina vraća svoj broj. `LockExternalOrderAsync()` zaključa jednu porudžbinu (`FOR UPDATE`, uz filter firme) i posebnim upitom učita stavke, iz istog razloga kao `LockOrAddExternalOrderAsync()`.

**Prijemi u `AppDbContext.cs`**, migracija `AddReceipts`: tabele `Receipts` (indeksi `(TenantId, PostedAt)` za listu i `(TenantId, DocumentKey)` za isti dokument) i `ReceiptLines` (ID stavke `ValueGeneratedNever`, kao kod stavki porudžbine). Obe imaju filter firme.

**Izmene u `AppDbContext.cs` i `DependencyInjection.cs`**: tabela `SalesChannels` (tip i status kao tekst, jedinstven indeks `(TenantId, Type)`), migracija `AddSalesChannels`; registracija Data Protection-a, imenovanog HTTP klijenta i servisa. Infrastructure sada referencira `Microsoft.AspNetCore.App` (deo .NET-a, ne NuGet paket), zbog Data Protection-a.

### Zalihe.Web

**`Program.cs`**: ulazna tačka, u dva dela:
1. **Registracija servisa** (`builder.Services...`): `TimeProvider` (sat koji se u testovima može zameniti), infrastruktura, Identity, `ProblemDetails` sa kodovima, kontroleri sa antiforgery filterom i formatom validacionih grešaka, OpenAPI.
2. **Pipeline** (`app.Use...`): redosled middleware-a kroz koje prolazi svaki zahtev. **Redosled je bitan:** `UseExceptionHandler` je prvi da uhvati greške iz svega posle njega, `UseAuthentication` mora pre `UseAuthorization` (prvo „ko si”, pa „smeš li”), a `MapControllers` je na kraju.

**Produkcija u `Program.cs`**: deo pipeline-a radi samo u produkciji.
- **Forwarded headers** (`ForwardedHeaders:Enabled`, uključeno samo u produkcijskom compose-u). Caddy završava HTTPS i aplikaciji šalje običan HTTP sa zaglavljem `X-Forwarded-Proto: https`. `UseForwardedHeaders` je prvi u pipeline-u, pa `Request.IsHttps` posle njega kaže istinu i kolačići dobijaju `Secure`. Lista dozvoljenih proxyja je prazna, jer do porta aplikacije stiže samo Caddy. Lokalno je isključeno, jer bi tu bilo ko mogao da pošalje ta zaglavlja.
- **`UseStaticFiles`** servira React build iz `wwwroot`. Fajlovi pod `/assets` imaju hash u imenu i keširaju se godinu dana, a `index.html` se ne kešira (`Hosting/SpaFiles.cs`), pa posle deploya browser odmah dobije novu verziju.
- **`MapFallbackToFile("index.html")`**: svaka adresa bez ekstenzije (`/items/…`, `/invite/…`) dobija React stranu, a React Router odluči šta prikazuje. Pre toga `Map("/api/{**path}")` nepoznatu API adresu pretvara u 404 ProblemDetails, da klijent ne bi dobio HTML umesto JSON-a.
- **`/health`** (`Hosting/DatabaseHealthCheck.cs`): odgovara `Healthy` dok je baza dostupna. Docker i uptime monitor ga koriste.
- **`Database:MigrateOnStartup`**: u produkciji nova verzija sama primeni migracije pri pokretanju (EF Core za to vreme zaključa bazu). Lokalno to radi `dotnet ef`, a u testovima factory.
- **HSTS** (`UseHsts`) van razvoja. Preusmerenje sa HTTP-a na HTTPS radi Caddy.

**`Auth/IdentitySetup.cs`**: `AddAppIdentity()`:
- `AddIdentityApiEndpoints<User>`: registruje Identity sa kombinovanom šemom `BearerAndApplicationScheme`. Zahtev može da se autentifikuje bearer tokenom (mobilna aplikacija kasnije) ili cookie-jem (web sada). Namerno se **ne** zove `MapIdentityApi()`, jer projekat ima sopstvene endpointe sa kodovima grešaka.
- Pravila lozinke: najmanje 8 znakova, bez obavezne složenosti (preporuka NIST-a).
- `ConfigureApplicationCookie`: ime cookie-ja, trajanje 14 dana i `SlidingExpiration` (produžava se dok je korisnik aktivan). `SameSite=Lax` znači da browser ne šalje cookie uz većinu zahteva sa drugih sajtova.
- `AddAntiforgery`: header u kom frontend šalje token. Njegov kolačić, za razliku od kolačića za prijavu, podrazumevano nije `Secure`, pa je `SecurePolicy = SameAsRequest`: preko HTTPS-a jeste.

**`Auth/AuthContracts.cs`**: oblici zahteva i odgovora (DTO). Oni su **odvojeni od entiteta**: klijent nikad ne dobija `User` direktno, jer bi tako procurio hash lozinke. Atributi `[Required(ErrorMessage = "validation.required")]` imaju **kod umesto poruke**, i taj trik omogućava da ugrađena validacija daje kodove aplikacije.

**`Auth/AuthController.cs`**: četiri endpointa. Svaka metoda samo pozove servis ili Identity i pretvori rezultat u HTTP odgovor:
- `Register`: poziva `AccountService` i vraća token za ekran sa kodom; korisnik još nije prijavljen. `ConfirmRegistration` proverava kod, pa `SignInAsync` (postavlja cookie) i vraća `204 No Content`, jer frontend posle toga ionako zove `me`. `ResendRegistrationCode` šalje nov kod. Sva tri dele ograničenje po IP adresi (`RegistrationRateLimit`).
- `Login`: `PasswordSignInAsync` proverava lozinku, postavlja cookie i broji neuspešne pokušaje (`lockoutOnFailure: true`, zaključavanje posle 5 pokušaja). Greška za pogrešan email i pogrešnu lozinku je ista (`auth.invalid_credentials`), da napadač ne može da otkrije koji emailovi postoje.
- `Logout`: briše cookie. Ima `[Authorize]` i traži antiforgery token.
- `Me`: vraća ko je prijavljen i izdaje antiforgery token.
- `[ProducesResponseType]` atributi opisuju svaki mogući odgovor u OpenAPI-ju, pa Orval generiše tačne tipove, uključujući greške.
- `Name = "Login"` u `[HttpPost("login", Name = "Login")]` postaje `operationId` u OpenAPI-ju, a od njega Orval pravi ime hooka (`useLogin`). Svaki novi endpoint treba da ima ime.

**Zaboravljena lozinka** (`AuthController`: `POST forgot-password` i `POST reset-password`, logika u `AccountService`): `RequestPasswordResetAsync` pravi Identity token (`GeneratePasswordResetTokenAsync`, važi 2 sata, `DataProtectionTokenProviderOptions` u `IdentitySetup`), kodira ga Base64Url da bi stao u adresu i šalje link `/reset-password?email=…&token=…` preko `AlertEmails.SendPasswordResetAsync`. Nepoznata adresa ne dobija ništa, a odgovor je uvek 204, da forma ne otkriva koji emailovi postoje; `IMemoryCache` pušta najviše jedan email po nalogu na 2 minuta. `ResetPasswordAsync` postavlja lozinku (Identity menja security stamp, pa link ne radi drugi put), poništava zaključavanje i prijavljuje korisnika. Pogrešan, iskorišćen ili istekao token je `auth.reset_invalid`, a pravila lozinke idu na polje `newPassword`. Frontend: `ForgotPasswordPage` (`/forgot-password`, samo za neprijavljene) i `ResetPasswordPage` (`/reset-password`, kao i link poziva radi prijavljen ili ne).

**`Auth/AccountController.cs`**: podešavanja (`/api/account`): `PUT company`, `PUT profile` i `POST password`. Prva dva vraćaju `CurrentUserResponse`, isti oblik kao `me`, pa frontend samo zameni podatke i meni, ime i jezik se odmah promene. Posle promene lozinke Identity menja „security stamp”, pa `RefreshSignInAsync` ovom uređaju izda nov cookie; ostali uređaji se odjave kad se njihov cookie sledeći put proveri. U v1 svaki korisnik firme sme da promeni naziv; sa ulogama (SPEC 11.2) to postaje pravo admina.

**`Auth/InvitationsController.cs`** (bez prijave): `GET /api/invitations/{token}` (firma, email i ko poziva; 404 `invitation.invalid` za nepostojeći, iskorišćen, opozvan ili istekao) i `POST .../accept` (pravi nalog i prijavljuje). U `AccountController` su `GET users`, `GET invitations`, `POST invitations` i `DELETE invitations/{id}`.

**`Auth/CookieAntiforgeryFilter.cs`**: zaštita od **CSRF** napada. Problem: ako je korisnik prijavljen, a zlonamerni sajt pošalje formu na API, browser sam doda cookie. Rešenje:
- `IssueToken()`: `me` postavlja cookie `XSRF-TOKEN` koji JavaScript **može da pročita** (`HttpOnly = false`). Tuđi sajt ne može da pročita cookie-je druge adrese.
- Frontend uz svaki POST, PUT ili DELETE kopira taj token u header `X-XSRF-TOKEN`.
- `OnAuthorizationAsync()`: za zahteve koji menjaju podatke proverava da li je korisnik prijavljen **cookie-jem**, i ako jeste, traži ispravan token. GET zahtevi i bearer token se ne proveravaju, jer ih browser ne šalje automatski. Tako je propisano u CLAUDE.md.
- Implementira `IAsyncAuthorizationFilter`, pa se izvršava pre akcije kontrolera. Registrovan je globalno u `Program.cs`, pa važi za svaki budući endpoint i ne može da se zaboravi.
- Prijava i registracija nemaju ovu proveru, jer korisnik tada još nije prijavljen (moguć je „login CSRF”, retka i niskorizična vrsta napada).

**`Errors/ApiProblemDetails.cs`**: format greške. Proširuje standardni `ProblemDetails` (RFC 9457) poljima `Code` i `Errors`. Postoji kao klasa da bi OpenAPI i Orval znali tačan oblik.

**`Errors/ApiProblems.cs`**: sve oko pravljenja grešaka:
- `Result()`: pravi odgovor sa greškom (status, kod, polja i `traceId` za pretragu logova) i tipom `application/problem+json`.
- `FromInvalidModelState()`: kad padne ugrađena validacija (`[Required]`, `[EmailAddress]`), pretvara je u format aplikacije sa kodom po polju. `ToCode()` prepoznaje da li je poruka kod (ima tačku, nema razmaka) ili tekst frameworka (npr. neispravan JSON), koji postaje `validation.invalid`. `ToFieldName()` pretvara `CompanyName` u `companyName`, kako se polje zove u JSON-u.
- `AddDefaultCode()`: greške koje pravi sam framework (401 kad korisnik nije prijavljen, 404, 500 kod neočekivanog izuzetka) takođe dobijaju kod. Frontend tako **uvek** ima kod za prevod.

Primer odgovora sa greškom:

```json
{
  "status": 400,
  "title": "Bad Request",
  "code": "validation.failed",
  "errors": [
    { "field": "password", "code": "auth.password_too_short", "params": { "min": 8 } }
  ],
  "traceId": "00-..."
}
```

**`Tenancy/TenantMiddleware.cs`**: posle autentifikacije čita claim `tenant_id` i postavlja `TenantContext`. Za sesije napravljene pre nego što je claim postojao, firmu jednom čita iz baze.

**`Items/ItemContracts.cs`**: `ItemRequest` (isti za dodavanje i izmenu) sa validacijom preko kodova. Neobavezna polja imaju podrazumevanu vrednost `null`, pa ih OpenAPI (i TypeScript) ne traži. `[Range]` granice se čitaju sa `ParseLimitsInInvariantCulture = true`: bez toga, na računaru sa srpskim podešavanjima (decimalni zarez) parsiranje `"9999999999999999.99"` baca izuzetak i svako pravljenje artikla vraća 500. Tu grešku čuva test `ItemContractsTests`.

**`Items/ItemsController.cs`**: `GET /api/items` (lista sa `search`, `category`, `includeInactive`, `page`, `pageSize`), `GET /api/items/{id}`, `GET /api/items/categories`, `POST /api/items` (vraća `201 Created`), `PUT /api/items/{id}`, `POST /api/items/{id}/deactivate` i `POST /api/items/{id}/activate`. Deaktivacija je zasebna akcija, a ne polje u izmeni, jer je to drugačija namera korisnika. Ceo kontroler ima `[Authorize]`.

**JSON podešavanja u `Program.cs`**: enumi putuju kao kodovi (`"kom"`), a brojevi moraju biti JSON brojevi (`NumberHandling.Strict`). Bez toga bi OpenAPI opisivao brojeve kao „broj ili tekst”, pa bi TypeScript tipovi bili `number | string`. Ista podešavanja važe i za generisanje OpenAPI dokumenta (`ConfigureHttpJsonOptions`).

**`Dashboard/DashboardController.cs`**: `GET /api/dashboard`.

**Slike u `Items/ItemsController.cs`**: `PUT /api/items/{id}/image` (`multipart/form-data`, polje `file`; granica zahteva je 4 MB, da servis za sve do toga vrati svoj kod), `GET` (sa `Cache-Control: private, immutable`, `X-Content-Type-Options: nosniff` i CSP `sandbox`, da se fajl nikad ne izvrši kao nešto drugo) i `DELETE`. Antiforgery važi kao za svaki drugi zahtev koji menja podatke.

**`Reports/ReportsController.cs`**: `GET /api/reports/summary`, `top-sellers`, `slow-movers` i `stock-value`.

**`Exports/ExportsController.cs`**: `GET /api/exports/items` i `GET /api/exports/movements?from=&to=` (datumi `2026-12-01`) vraćaju CSV sa `Content-Disposition` imenom fajla i `Cache-Control: private, no-store`. Fajl piše **`Infrastructure/Exports/CsvExports.cs`**: UTF-8 sa BOM-om, `;` između kolona i decimalni zarez bez obzira na jezik (Excel podešen za Srbiju), zaglavlja i jedinice na jeziku korisnika (`ExportTexts.resx`, `ExportTexts.en.resx`), vreme po beogradskom. Tekst koji počinje sa `=`, `+`, `-` ili `@` dobija apostrof ispred, da ga Excel ne izvrši kao formulu (naziv proizvoda iz prodavnice može biti bilo šta). Srpska zaglavlja su ona koja CSV uvoz prepoznaje, pa izvezeni artikli mogu ponovo da se uvezu.

**`Imports/ImportsController.cs`**: `POST /api/imports/items/analyze`, `/preview` i `/api/imports/items`, sve kao `multipart/form-data` (fajl + broj kolone za svako polje, `ItemImportForm`). Fajl se šalje u svakom koraku, pa server ne čuva stanje između koraka. Najveći fajl je 5 MB.

**`Stock/StockController.cs`**: `POST /api/items/{id}/movements` i `GET /api/stock/summary`. Istorija je u `GET /api/items/{id}/history` (`ItemsController`), zajedno sa izmenama artikla. Namerno nema endpointa za izmenu ili brisanje kretanja.

**`Auth/HttpCurrentUser.cs`**: `ICurrentUser` iz claima prijavljenog korisnika.

**`Auth/Policies.cs`**: ko šta sme, kao politike nad claimom uloge: `Policies.Admin` (firma, korisnici, uloge, pozivi, povezivanje prodavnice i ključevi) i `Policies.Manager` (admin i menadžer: uvoz, izveštaji, provera prodavnice, provera stanja). Endpoint bez politike je za svakog korisnika firme. Zabranjen zahtev je 403 `ProblemDetails` sa kodom `auth.forbidden`. `RoleTests` proverava svaki takav endpoint za zaposlenog i menadžera, promenu uloge bez ponovne prijave i poslednjeg admina. `PUT /api/account/users/{id}/role` menja ulogu; poziv (`POST /api/account/invitations`) obavezno nosi ulogu.

**`Controllers/HealthController.cs`**: `GET /api/health`. Brza provera da API radi, a kasnije i za monitoring u produkciji.

**`appsettings.Development.json`**: connection string za lokalni Docker Postgres. Učitava se samo u Development okruženju.

**`Properties/launchSettings.json`**: profili za `dotnet run`. Profil `http` pokreće API na portu 5131, i na njega pokazuje Vite proxy.

**`Zalihe.Web.http`**: fajl za ručno slanje zahteva iz VS Code-a („Send Request”).

**`Webhooks/WooCommerceAuthCallbackController.cs`**: `POST /webhooks/woo/authorize`, prima ključeve koje prodavnica pošalje kad vlasnik odobri pristup (`user_id` je naš token, `consumer_key`, `consumer_secret`). Kao webhook: `[AllowAnonymous]`, bez antiforgery tokena i van OpenAPI dokumenta. Firma se nađe po hešu tokena (`FindShopAuthorizationTenantAsync`, još jedna metoda koja prelazi granicu firmi). Nepoznat token → 404, istekao, već iskorišćen ili ključevi koji ne liče na WooCommerce → 400. Na sve osim 200 prodavnica vlasniku prikaže grešku i obriše ključ.

**`ShopAuthorizationSettings`** (u `Channels/ISalesChannel.cs`): `callback_url` je `Webhooks:BaseUrl` (u produkciji javna https adresa), osim kad je zadat `Webhooks:AuthCallbackBaseUrl`. WooCommerce šalje ključeve samo na https, pa je lokalno to `https://host.docker.internal:7135` (profil `https`). `return_url` je `Email:AppUrl`, adresa na kojoj korisnik otvara aplikaciju. Bez https adrese aplikacija ne kreće (kao bez `Webhooks:BaseUrl`).

**`docker/woocommerce/zalihe-local-auth.php`**: samo za lokalni razvoj. Dozvoljava port 7135 i prihvata .NET razvojni sertifikat za `host.docker.internal`, jer mu kontejner ne veruje.

**`Webhooks/WooCommerceWebhooksController.cs`**: `POST /webhooks/woo/{channelId}`, poziva ga prodavnica, ne korisnik: `[AllowAnonymous]`, bez antiforgery tokena (zahtev nema cookie) i van OpenAPI dokumenta (`IgnoreApi`). Redosled: ping (formular `webhook_id=…` bez potpisa) → 200 odmah, čak i pre nego što je kanal sačuvan; nepoznat kanal → 404; firma iz kanala → `TenantContext`; pogrešan potpis → 401; sve ostalo → 200. Telo se čita kao bajtovi, jer se potpis računa nad tačnim bajtovima, najviše 1 MB. MVC sam pročita telo formulara, pa se ping prepoznaje preko `Request.Form`, a ne iz tela.

**`appsettings.Development.json`, `Webhooks:BaseUrl`**: `http://host.docker.internal:5131`, adresa računara kako je vidi WordPress kontejner. U produkciji je to javna HTTPS adresa aplikacije.

**`Orders/OrdersController.cs`**: `GET /api/orders` (`search`, `status`, `unlinkedOnly`, `page`, `pageSize`); `POST /api/orders` pravi ručnu porudžbinu (201 sa porudžbinom, 400 sa greškama polja); `PUT /api/orders/{id}/status` (`confirmed` ili `cancelled`) menja samo ručnu porudžbinu: tuđa ili nepostojeća je 404, a porudžbina iz prodavnice 409 `order.not_manual`, jer nju menja samo prodavnica (webhook i usklađivanje). Sme svako prijavljen, i zaposleni (SPEC 11.2: porudžbine). Zahtevi su u `OrderContracts.cs`.

**`Receipts/ReceiptsController.cs`**: `GET /api/receipts` (`search`, `page`, `pageSize`), `GET /api/receipts/{id}` (404 za tuđ ili nepostojeći) i `POST /api/receipts` (201 sa `Location`, 400 sa greškama polja, 409 `receipt.duplicate_document`). Izmene i brisanja nema: greška se ispravlja korekcijom. Sme svako prijavljen (SPEC 11.2: prijem sme svako ko sme kretanja). Zahtevi su u `ReceiptContracts.cs`.

**`Channels/ChannelsController.cs`**: `GET /api/channels`, `POST /api/channels/woocommerce` (201), `POST /api/channels/woocommerce/authorizations` (adresa stranice za odobrenje) i `POST /api/channels/woocommerce/authorizations/{id}/complete` (201), `POST /api/channels/{id}/check` i `PUT /api/channels/{id}/credentials`, `GET /api/channels/{id}/products/preview` i `POST /api/channels/{id}/products/import` (telo: `createExternalIds`). Tuđi kanal vraća 404, kao i kod artikala. Pregled je GET jer ništa ne menja; greška prodavnice je 400 sa kodom.

### src/web (React)

```
src/web/
├── openapi.json            OpenAPI dokument API-ja (commituje se, iz njega Orval generiše klijent)
├── orval.config.ts         podešavanje generisanja klijenta
├── scripts/fetch-openapi.mjs  preuzima openapi.json iz pokrenutog API-ja
├── vite.config.ts          Vite, proxy /api → backend, podešavanje Vitest-a
└── src/
    ├── main.tsx            ulazna tačka: fontovi, Mantine stilovi, i18n, ruter
    ├── AppProviders.tsx    Mantine tema + TanStack Query (koriste ga i testovi)
    ├── queryClient.ts      podrazumevana podešavanja za upite (greške 4xx se ne ponavljaju)
    ├── router.tsx          sve rute aplikacije
    ├── theme.ts            Mantine tema i dizajn tokeni iz DESIGN.md
    ├── i18n.ts             podešavanje react-i18next, izbor jezika
    ├── locales/            sr-Latn.json i en.json
    ├── api/
    │   ├── http.ts         fetch koji koristi generisani klijent
    │   ├── errors.ts       ApiError i prevođenje kodova grešaka
    │   └── generated/      GENERISANO, ne menja se ručno
    ├── auth/               useCurrentUser, zaštita ruta
    ├── layout/             AuthLayout (prijava) i AppLayout (bočna navigacija)
    ├── pages/              ekrani: LoginPage, RegisterPage, HomePage
    ├── components/         male zajedničke komponente (Logo, Eyebrow, LanguageSwitch)
    ├── lib/format.ts       formatiranje brojeva i datuma preko Intl
    ├── stores/ui.ts        Zustand: UI stanje cele aplikacije (brza pretraga, forma za utisak)
    └── test/               podešavanje testova i pomoćne funkcije
```

**Kako frontend priča sa API-jem.** Klijent se nikad ne piše ručno:
1. Backend opisuje endpointe (`[ProducesResponseType]`, `Name = ...`).
2. `npm run api` preuzme `openapi.json` iz pokrenutog API-ja i pokrene Orval.
3. Orval u `src/api/generated/` napravi tipove (`CurrentUserResponse`, `RegisterRequest`...) i hookove (`useGetCurrentUser`, `useLogin`...).
4. Komponente koriste hookove. Ako se API promeni, TypeScript odmah pokaže gde frontend više ne odgovara.

`openapi.json` se commituje, pa se u git diff-u vidi svaka promena API-ja.

**Gde živi stanje.**
- Podaci sa servera: TanStack Query (generisani hookovi), nikad kopija u drugom stanju.
- Deljeno UI stanje koje otvara više ekrana (brza pretraga, forma za utisak): Zustand, `stores/ui.ts`.
- Lokalno stanje jednog ekrana ili komponente: `useState`.
- Filteri, pretraga i strana tabele: URL, pa link i dugme Nazad čuvaju prikaz.

**`vite.config.ts`**: **proxy** `/api` → `http://localhost:5131` (promenljiva `API_URL` ga preusmerava, npr. `API_URL=http://localhost:5199 npm run dev`). U razvoju browser priča samo sa Vite-om (5173), a Vite prosleđuje API pozive backendu. Browser zato vidi jednu adresu, cookie radi bez CORS podešavanja, a produkcija izgleda isto (ASP.NET servira i React i API sa iste adrese). Tu je i podešavanje Vitest-a (jsdom, `src/test/setup.ts`).

Build deli kod na tri dela (`codeSplitting.groups`):
- `react`: React, React Router i TanStack Query
- `mantine`: Mantine
- kod aplikacije

Biblioteke se menjaju mnogo ređe od aplikacije, pa ih browser čuva i posle deploya, a nova verzija preuzme samo kod aplikacije.

**`api/http.ts`**: `customFetch()` je jedina funkcija kroz koju idu svi API pozivi (Orval je poziva iz generisanog koda):
- šalje cookie (`credentials: 'same-origin'`);
- za POST, PUT i DELETE čita cookie `XSRF-TOKEN` i šalje ga u headeru `X-XSRF-TOKEN` (antiforgery);
- za odgovor koji nije 2xx baca `ApiError`, pa TanStack Query zna da je zahtev pao.

**`api/errors.ts`**: greške API-ja na frontendu:
- `ApiError`: status, kod i lista grešaka po polju, pročitani iz `ProblemDetails`.
- `formErrorMessage()`: poruka za formu u celini (npr. „Pogrešan email ili lozinka.”). Nepoznat kod daje opštu poruku, a greška mreže „Server nije dostupan”.
- `fieldErrorMessages()`: poruke po polju (`{ email: "Nalog sa ovom email adresom već postoji." }`), sa parametrima (`{{min}}`). Forma ih samo prosledi u `error` prop polja.

**`theme.ts`**: jedino mesto sa hex vrednostima boja:
- dva seta tokena iz DESIGN.md, `dark` i `light`, istog oblika (`Tokens`). `schemeVariables()` od njih pravi CSS promenljive (`--z-bg`, `--z-surface`, `--z-accent-text`, `--z-status-low`...), a `cssVariablesResolver` ih postavlja za svaku temu;
- Mantine-ove promenljive (`--mantine-color-body`, `--mantine-color-dimmed`, `--mantine-color-disabled`...) usmerene su na te tokene, pa i ugrađene komponente prate temu umesto Mantine-ove hladne sive;
- paleta `olive` (primarna boja oko akcenta) i `dark` (Mantine iz nje izvodi podrazumevane boje tamne teme);
- fontovi, veličine, zaobljenja i razmaci, plus podrazumevani izgled za `Button` (40 px, tekst `on-accent` na maslinastoj), `Input`, `Modal`, `SegmentedControl`, `Table`, `Badge`...

Komponente koriste `var(--z-...)` ili Mantine propove (`c="dimmed"`), nikad hex. Kad Mantine stil nije dovoljan, koristi se CSS modul (npr. `AppLayout.module.css`), ali i tamo samo sa tokenima. Za tekst u akcent boji uvek se koristi `--z-accent-text`, a ne `--z-accent`, jer svetla maslinasta nije čitljiva na beloj pozadini.

**`colorScheme.ts` i `components/ThemeToggle.tsx`**: izbor teme. Tamna je podrazumevana, a izbor se čuva u browseru (`localStorage`, ključ `zalihe.colorScheme`), ne na nalogu, pa telefon i računar mogu imati različite teme. Prekidač stoji u bočnoj navigaciji i na stranici za prijavu. `index.html` ima mali skript koji pročita isti ključ pre nego što se React učita, da stranica ne bi bljesnula pogrešnom temom.

**`global.css`**: ono malo stilova koje Mantine tema ne može da izrazi: vidljiv fokus (`.z-focus`, okvir od 2 px u `accent-text` boji, preko `theme.focusClassName`), hover za linkove i širina modala (`--z-modal-width`: 760 px, na ekranima širim od 1920 px 880 px), koju tema koristi kao podrazumevanu veličinu svakog modala.

**`i18n.ts`**: učitava oba prevoda i bira jezik: pre prijave iz browsera (`localStorage`), a posle prijave iz `User.Language` (to radi `useCurrentUser`). `setLanguage()` menja jezik i pamti izbor. Pri promeni jezika ažurira se i `<html lang>`, što je bitno za čitače ekrana.

**`lib/format.ts`**: brojevi i datumi isključivo preko `Intl`:
- `formatNumber()`: `1.284.350` i `12,5` na srpskom, `1,284,350` i `12.5` na engleskom;
- `formatSignedQuantity()`: `+24` i `−2`, sa pravim znakom minus (`−`, ne crtica);
- `formatMoney()`, `formatLongDate()` („četvrtak, 1. oktobar”);
- `parseDecimal()`: unos korisnika prihvata i `12,5` i `12.5`. Kad postoje oba separatora, poslednji je decimalni (`1.284,5`).

**`auth/useCurrentUser.ts`**: jedan izvor istine o tome ko je prijavljen: poziva `GET /api/auth/me` preko generisanog hooka. Odgovor 401 znači da korisnik nije prijavljen (`isAnonymous`), i taj upit se ne ponavlja. Isti poziv izdaje i antiforgery token.

**`auth/RouteGuards.tsx`**:
- `RequireAuth`: deo aplikacije za prijavljene. Dok se proverava prikazuje loader, a neprijavljenog šalje na `/login` i pamti gde je hteo da ide.
- `PublicOnly`: prijavljenog korisnika sa `/login` i `/register` šalje u aplikaciju.

**`router.tsx`**: rute su ugnežđene: guard → layout → stranica. Tako svaka nova stranica za prijavljene automatski dobija zaštitu i bočnu navigaciju, samo se doda u listu. Ruta može da nosi i širinu sadržaja: `handle: { width: 'wide' }` za ekrane sa tabelama i pregledima, sada sve stranice aplikacije (do 1920 px), a bez toga važi `normal` (do 1180 px), predviđeno za stranice sa tekstom i formama.

Početna, prijava i registracija su u glavnom paketu. Sve ostale stranice se učitavaju tek kad se prvi put otvore (`lazy: async () => ({ Component: (await import(...)).X })`). Pri prelasku na takvu stranicu ruter drži trenutnu stranu na ekranu dok se fajl ne preuzme, pa ništa ne bljesne. Za adresu otvorenu direktno, dok se njen fajl preuzima, prikazuje se `HydrateFallback` (`layout/StartingUp.tsx`), koji ne prikazuje ništa. Nova stranica se dodaje isto tako, kao `lazy`.

**`lib/usePhone.ts`**: `true` ispod `sm` prekida, tamo gde se navigacija skuplja u meni. Tabele sa mnogo kolona tada daju mesto užem rasporedu: artikli i istorija artikla imaju dve kolone (šta je to, i broj), a porudžbine jednu ćeliju po porudžbini. Najvažniji broj je tako uvek na ekranu, bez pomeranja u stranu. Širina se čita već pri prvom prikazu, pa se široka tabela ne pojavi ni na trenutak. U testovima `onPhone()` (`test/phone.ts`) prikazuje stranu kao na telefonu.

**`layout/pageWidth.ts`**: `usePageWidth()` čita širinu iz najdublje rute, a `AppLayout` je primeni kao `data-width` na glavni sadržaj. Raspored je fluidan do te granice, a veličina teksta se ne menja sa širinom ekrana (DESIGN.md).

**`layout/AppLayout.tsx`**: okvir po maketi: bočna navigacija od 232 px, logo, stavke, firma i korisnik dole, dugme za odjavu. Na telefonu se navigacija sklapa iza dugmeta „meni”. U `navItems` su samo ekrani koji postoje, a `navItemsFor` ostavlja one koje uloga sme da otvori (Izveštaji samo za admina i menadžera).

**`auth/permissions.ts`**: `usePermissions()` iz uloge prijavljenog korisnika: `manageCompany` (admin), `manage` (admin i menadžer), isto kao politike u API-ju, i `seePurchasePrices` (iz `canSeePurchasePrices`). Bez prava na cene nema polja za nabavnu cenu u formi artikla, kolone i sortiranja po vrednosti na Artiklima ni vrednosti na artiklu i Početnoj (brojki je tada tri). Prekidač „Zaposleni vide nabavne cene” je u Podešavanjima → Korisnici. Ekrani samo izostave ono što bi API odbio: uvoz na Artiklima i Početnoj, „Poveži proizvode” u porudžbini, dugmad na kartici prodavnice, povezivanje prodavnice (ostali vide da to radi administrator) i delove Podešavanja (Firma samo admin, Održavanje admin i menadžer; nedozvoljen deo otvara prvi dozvoljen). `RequirePermission` u `RouteGuards.tsx` čuva rute uvoza i izveštaja, za stari link. U testovima stranica je prijavljen `testUser` (admin) iz `test/render.tsx`, osim kad test kaže drugačije.

**`pages/`**: forme drže stanje u `useState`, šalju ga generisanim hookom (`useLogin`, `useRegister`) i greške prikazuju preko `fieldErrorMessages` i `formErrorMessage`. Validaciju radi API, a frontend je samo prikazuje, kako traži pravilo „sva poslovna logika je u API-ju”. Posle uspešne prijave invalidira se upit `me`: tako se učita korisnik i novi antiforgery token, pa se ide dalje.

**`components/DecimalInput.tsx`**: polje za decimale. Čuva tačno ono što je korisnik otkucao (`12,5` ili `12.5`), a tek pri slanju ga `readDecimal()` iz `lib/format.ts` pretvara u broj. Ako unos nije broj, forma prikaže „Unesi broj” i ne šalje zahtev. To je jedina provera na frontendu, jer se tiče formata unosa, a ne poslovnih pravila.

**`pages/items/ItemsPage.tsx`**: ekran „Artikli” po maketi: naslov sa brojem artikala, pretraga, tabela (artikal sa kategorijom, šifra, minimalna zaliha sa jedinicom mere) i paginacija „1–20 od N”. Pretraga i strana su u adresi (`/items?q=etiop&page=2`), pa ih osvežavanje i dugme „nazad” čuvaju. Pretraga se šalje 300 ms posle poslednjeg slova (`useDebouncedValue`), a `keepPreviousData` drži staru listu dok stiže nova, pa tabela ne treperi. Klik na red otvara izmenu; za tastaturu je naziv artikla pravo dugme. Prekidač „Prikaži neaktivne” (`?inactive=1`) uključuje neaktivne artikle, koji imaju oznaku „Neaktivan” (tekst, ne samo boja). Kolone Stanje, Status, Prodaja 30d i Vrednost dolaze sa kretanjima zaliha.

**`pages/HomePage.tsx`**: Početna po maketi: traka sa četiri brojke, „Treba naručiti” (traka pokazuje koliki deo minimuma je ostao) i „Poslednja kretanja” (`formatRecentTime()`: danas vreme, „juče”, ranije datum). Nova firma vidi poziv da doda ili uveze artikle. Dugmad „Prijem robe” i „Prodaja van sajta” i kanali prodaje sa makete dolaze sa tim ekranima.

**`pages/items/ImportPage.tsx`**: uvoz u tri koraka (`Stepper`): fajl (uz uputstvo i primer fajla napravljen u browseru), kolone (predlog iz API-ja je unapred izabran, uz pregled prvih redova) i pregled (spremno, greške, preskočeno, problemi po redu i dugme „Uvezi N artikala”, sa ispravnom srpskom množinom).

**`pages/items/ItemDetailPage.tsx`**: stranica artikla (`/items/{id}`): traka sa stanjem, minimumom, prodajom za 30 dana i vrednošću, dugmad Izmeni / Prijem / Prodaja / Povrat / Korekcija i istorija (kretanja i izmene artikla, sa filterima Sve / Količina / Izmene artikla). `formatChangeValue()` prikazuje zabeležene vrednosti u formatu jezika, sa jedinicom i valutom. Klik na artikal u listi vodi ovde.

**`pages/items/MovementModal.tsx`**: unos kretanja. Prodaja pravi ručnu porudžbinu sa jednom stavkom (`POST /api/orders`, uz polje „Referenca”), pa je svaka prodaja i u Porudžbinama; prijem, povrat i korekcija su obična kretanja. Ispod količine prikazuje stanje posle unosa ili razliku kod korekcije, i upozorenje kad stanje ide u minus. To je samo prikaz: stvarnu promenu računa API.

**`components/stock.tsx`**: `StockStatusLabel` (tačka + tekst, nikad samo boja), `StockQuantity` (broj sa jedinicom, obojen za niske zalihe) i `MovementQuantity` (`+24` / `−2`).

**`components/ItemImage.tsx`**: slika artikla u kvadratu (36 px u listi, 72 px na artiklu), `loading="lazy"`, prazan `alt` jer je naziv uvek pored. Bez slike, ili kad se slika ne učita (obrisana u prodavnici), ostaje prazan okvir sa tihom ikonom.

**`pages/items/ItemImagePicker.tsx`**, **`ItemImageEditor.tsx`** i **`lib/shrinkImage.ts`**: slika (88 px) sa „Dodaj sliku” ili „Promeni sliku” i, za sliku koju je dodao korisnik, „Ukloni sliku”. `ItemImagePicker` bira i smanjuje sliku. Na stranici artikla je `ItemImageEditor` čuva odmah, a `ItemModal` je za nov artikal drži u browseru i šalje posle `createItem`, jer adresa slike traži ID artikla. Ako artikal uspe, a slika ne, modal to kaže, nudi otvaranje artikla i više ne nudi čuvanje, koje bi vratilo grešku za zauzetu šifru. Pre slanja `shrinkImage()` sliku smanji na najviše 800 px (`fitWithin`), na beloj pozadini, kao WebP (ili JPEG u browseru koji ne ume WebP), i uspravi fotografiju sa telefona. Zato API-ju ne treba biblioteka za obradu slika. Slika koju browser ne može da otvori (npr. HEIC u Chrome-u) dobija poruku bez slanja.

**`components/FeedbackModal.tsx`**, **`ScreenshotField.tsx`**, **`FeedbackQuestion.tsx`** i **`pages/platform/FeedbackInbox.tsx`**: utisci (SPEC 11.10). „Pošalji utisak” je u `AppLayout` ispod menija i u „Više” na telefonu (`PhoneTabs` prop `feedback`). Modal šalje formu (`multipart/form-data`), pa slika ide u istom zahtevu i poruka se nikad ne sačuva bez nje. API zato prima zasebna polja forme, ne record, da imena u OpenAPI-ju ostanu malim slovom. Sliku korisnik bira ili lepi bilo gde u modalu; `useScreenshot` je smanji na 1600 px (`MAX_SCREENSHOT_SIDE`). `lib/client.ts` od User-Agent-a pravi „Chrome 131, macOS” za modal i listu. `FeedbackQuestion` je pitanje posle trenutka (sada samo posle CSV uvoza): ne prikazuje se dok se ne zna da korisnik nije odgovorio, a posle odgovora zahvalnica ostaje do izlaska sa ekrana. Platforma ima dve pilule, „Firme” (`/platform`) i „Utisci” (`/platform/feedback`), da link iz emaila vodi pravo na utiske.

**`pages/items/ItemModal.tsx`**: jedna forma za dodavanje i izmenu. Bez `item` pravi novi artikal, a sa `item` popuni polja (decimale u formatu jezika, npr. `12,5`, preko `formatDecimalInput()`), šalje `PUT` i nudi „Deaktiviraj” ili „Aktiviraj”. Roditelj joj daje `key` po artiklu, pa forma pri svakom otvaranju kreće od podataka tog artikla. Jedinice mere dolaze iz generisane konstante `Unit`, dakle iz istog izvora kao na backendu. Kategorija nudi predloge iz `GET /api/items/categories`. Posle uspešnog čuvanja invalidiraju se lista i kategorije, pa se novi artikal odmah vidi.

**`layout/ChannelAlert.tsx`**: traka iznad svakog ekrana (osim „Kanali prodaje”, gde to piše na kartici) za svaku prodavnicu u grešci: od kada ne radi, prevedeni razlog, šta to znači (stanje ne stiže u prodavnicu, pa ona može da proda ono čega nema) i dugme „Otvori kanale”. Lista kanala se osvežava na 5 minuta (SPEC 11.1: u v1 umesto SignalR-a). Ovo je obaveštenje vlasnika iz SPEC 7.6; email dolazi sa upozorenjima (SPEC 2.5), kad se pravi slanje emailova.

**`pages/channels/ChannelsPage.tsx`**: „Kanali prodaje” (`/channels`). Bez povezane prodavnice prikazuje polje za adresu i dugme „Poveži prodavnicu”, koje vodi na stranicu za odobrenje u prodavnici (`lib/navigation.ts`, `leaveTo`, da bi testovi mogli da ga zamene), sa uputstvom kako povezivanje radi. „Unesi ključeve ručno” otvara staru formu (adresa, consumer key, consumer secret) sa uputstvom gde se ključevi prave; ukucana adresa ostaje pri prelasku. Po povratku iz prodavnice (`?authorization=…&success=1`) `AuthorizationReturn` jednom završi povezivanje (kutija koja se otvara), a greška nudi „Pokušaj ponovo” i „Počni ispočetka”; `success=0` kaže da pristup nije odobren. Sa prodavnicom prikazuje karticu: adresu, status (tačka i tekst, nikad samo boja), prevedeni razlog greške, od kada veza ne radi i dugmad „Proveri vezu” i „Promeni ključeve”. Rezultat provere se upiše direktno u keš liste (`setQueryData`), bez novog zahteva. `KeyFields.tsx` su polja za ključeve, zajednička za formu i `ReplaceKeysModal.tsx`, i skidaju razmake koji se često nalepe pri kopiranju.

**`pages/orders/OrdersPage.tsx`**: „Porudžbine” (`/orders`): naslov sa brojem i napomenom da se podaci kupaca ne preuzimaju, pretraga, pilule „Sve” i „Nepovezani proizvodi” (`?unlinked=1`), izbor statusa (`?status=`), tabela (broj, datum, status i da li skida sa stanja, prva dva proizvoda sa količinom, „još N” i broj nepovezanih) i paginacija. Adresa prodavnice se prikazuje samo kad su na strani porudžbine više prodavnica. Klik na red otvara `OrderModal.tsx`: proizvod u prodavnici, artikal u Zalihama (link) ili „Nije povezan”, naručeno i skinuto sa stanja, i objašnjenje kad porudžbina ne skida robu (status, nepovezan proizvod sa dugmetom „Poveži proizvode” na uvoz iz prodavnice, ili proizvod povezan posle porudžbine). Prozor koristi podatke iz reda liste, bez posebnog zahteva. `orderText.ts`: prevod statusa (nepoznat status iz dodatka prodavnice se prikazuje kao kod), naziv stavke i adresa bez `https://`.

**Ručne porudžbine na ekranu „Porudžbine”**: dugme „Nova porudžbina” (i u praznom stanju) otvara `NewOrderModal.tsx`: polje za pretragu artikala (isti API kao lista, po nazivu, šifri ili barkodu), stavke sa količinom i dugmadima − i + (isti artikal ponovo dodaje 1 na svoju stavku), referenca i napomena sa upozorenjem da se tu ne upisuju podaci kupca, i upozorenje kad stanje ide u minus. Ručna porudžbina u listi ima broj bez `#` (`orderNumber` u `orderText.ts`), a ispod broja poreklo („Ručno” ili adresa prodavnice, kad ih je na strani više vrsta) i referencu. U `OrderModal.tsx` ručna porudžbina nema kolonu „Proizvod u prodavnici”, prikazuje napomenu i ima dugme „Otkaži porudžbinu” ili „Ponovo potvrdi”; prozor se osveži iz liste.

**`components/ItemPicker.tsx`**: polje koje traži artikal po nazivu, šifri ili barkodu (isti API kao lista Artikli) i predaje izabrani formi, pa se isprazni za sledeći. Svaki rezultat pokazuje stanje. Koriste ga nova porudžbina i novi prijem.

**`pages/receipts/ReceiptsPage.tsx`**: „Prijem robe” (`/receipts`, u meniju posle Porudžbina): pretraga (`?q=`), tabela (dobavljač, dokument ili „bez broja”, datum dokumenta, broj stavki, vrednost samo za one koji vide cene, ko je uneo) i paginacija. Klik otvara `ReceiptModal.tsx` sa stavkama, cenama, vrednostima i ukupnim iznosom i napomenom da se proknjižen prijem ispravlja korekcijom. `?opened=` otvara prijem odmah, posle knjiženja.

**`pages/receipts/NewReceiptPage.tsx`**: „Novi prijem” (`/receipts/new`, širina forme): dobavljač, broj dokumenta, datum (podrazumevano danas, `todayIso`), stavke preko `ItemPicker` (isti artikal ponovo dodaje 1), količina sa − i +, nabavna cena popunjena trenutnom cenom artikla i „Postavi kao nabavnu cenu” kad se razlikuje, broj stavki i ukupno. Na `receipt.duplicate_document` pokaže kad je dokument već proknjižen i dugme „Ipak proknjiži”. Posle knjiženja vodi na listu sa otvorenim prijemom. Zaposleni bez prava na cene ne vidi polje za cenu ni iznose. `lib/format.ts` ima `formatDate` za datum bez vremena („2. 11. 2026.”, uvek isti dan bez obzira na vremensku zonu).

**`pages/reports/ExportModal.tsx`**: „Izvezi u Excel” na Izveštajima: artikli sa stanjem, i kretanja za period (podrazumevano ovaj mesec; kraj pre početka se ne šalje). Preuzimanje ide preko `downloadFile()` iz `lib/download.ts`: `fetch`, pa fajl pod imenom iz odgovora, a greška se prikaže u prozoru umesto da se otvori strana sa greškom.

**`pages/reports/ReportsPage.tsx`**: „Izveštaji” (`/reports`): traka sa četiri brojke, pilule za izveštaj (`?r=slowMovers`, `?r=stockValue`; najprodavaniji su podrazumevani), pretraga i kategorija (`?cat=`), pa tabela sa paginacijom. Učitava se samo izabrani izveštaj. Vrednost po kategoriji nema pretragu ni filter, a udeo računa od ukupne vrednosti (`formatPercent()`).

**`pages/settings/SettingsPage.tsx`**: „Podešavanja” (`/settings`, obična širina): tri male forme koje se čuvaju posebno (Firma, Moj nalog, Lozinka), sa `SaveButton` i `useShake`. Email nije polje, jer ne može da se menja. Jezik se primeni kroz `me` (`useCurrentUser`), čim se sačuva.

**`pages/settings/UsersSection.tsx`** i **`pages/AcceptInvitationPage.tsx`**: odeljak „Korisnici” (korisnici sa izborom uloge, poslati i istekli pozivi sa ulogom, „Pošalji ponovo” i „Opozovi”, forma za poziv sa izborom uloge, podrazumevano „Zaposleni”, i kratkim opisom šta uloga sme) i stranica linka iz emaila (`/invite/:token`, u `AuthLayout`, radi i kad je neko prijavljen; posle prihvatanja se keš briše i ulazi se kao novi korisnik).

**`pages/channels/ProductImportPage.tsx`**: „Uvoz proizvoda iz prodavnice” (`/channels/{id}/import`, dugme „Uvezi proizvode” na kartici kanala). Traka sa četiri brojke (novi, postoje u Zalihama, već povezano, preskočeno), tabela novih proizvoda sa izborom (svi su izabrani, korisnik isključuje ono što ne želi; zaglavlje ima „izaberi sve”), tabela povezivanja (link na postojeći artikal) i preskočeni sa prevedenim razlogom. Pregled se ne učitava ponovo pri povratku na prozor (`staleTime: Infinity`, `refetchOnWindowFocus: false`), jer je čitanje prodavnice sporo i opterećuje je. Posle uvoza se osvežavaju artikli, brojke i Početna, a pregled se briše iz keša.

Kad je sve već povezano, umesto teksta „sve je povezano” stoji i dugme „Osveži slike iz prodavnice”: isti uvoz bez novih artikala (`createExternalIds: []`), bez animacije, sa brojem proizvoda koji imaju sliku (`ImageCount`).

**Frontend testovi** (`*.test.ts(x)`, Vitest + React Testing Library):
- `locales.test.ts`: oba jezika imaju isti skup ključeva i nijedan prevod nije prazan;
- `format.test.ts`: formatiranje i unos brojeva;
- `errors.test.ts`: prevođenje kodova i parametara;
- `LoginPage.test.tsx`, `RegisterPage.test.tsx`, `VerifyEmailPage.test.tsx`: forma pošalje prave podatke i prikaže greške API-ja;
- `RouteGuards.test.tsx`: neprijavljeni idu na prijavu, prijavljeni vide aplikaciju;
- `NewReceiptPage.test.tsx`, `ReceiptsPage.test.tsx`: dve stavke sa cenama i izborom nove nabavne cene, prazna forma bez poziva API-ja, isti dokument i „Ipak proknjiži”, zaposleni bez cena; lista, prozor sa stavkama i ukupnim, otvoren prijem posle knjiženja, prazno stanje;
- `NewOrderModal.test.tsx`: dve stavke sa referencom i napomenom, isti artikal dvaput, upozorenje za minus, prazna porudžbina i količina 0 bez poziva API-ja;
- `MovementModal.test.tsx`, `ItemDetailPage.test.tsx`: prodaja kao porudžbina sa jednom stavkom i greška količine sa servera, unos kretanja (decimale, upozorenje za minus, razlika kod korekcije, greške), prikaz stanja i istorije;
- `HomePage.test.tsx`: brojke, artikli za naručivanje, poslednja kretanja i prazna Početna;
- `ImportPage.test.tsx`: ceo tok uvoza (predložene kolone, poslata polja, prevedeni problemi, uvoz), Excel fajl, onemogućena provera bez obaveznih kolona;
- `ProductImportPage.test.tsx`: brojke, novi, povezivanje i preskočeni sa razlogom; isključen proizvod se ne šalje; „izaberi sve”; greška prodavnice sa „Pokušaj ponovo”; sve već povezano;
- `OrdersPage.test.tsx`: statusi, proizvodi i „još N”, broj nepovezanih, filter i pretraga idu na server, prozor sa stavkama i linkom na povezivanje, objašnjenje za proizvod povezan posle porudžbine;
- `ReportsPage.test.tsx`: redni broj na drugoj strani, prelaz na robu koja stoji („Nikad”), udeo kategorije bez pretrage;
- `ChannelsPage.test.tsx`: povezivanje (poslata polja, kartica posle uspeha), prevedena greška prodavnice i greška ispod polja za adresu, provera veze koja otkrije opozvane ključeve, zamena ključeva;
- `ThemeToggle.test.tsx`: tamna tema na početku, klik prebacuje na svetlu i pamti izbor;
- `ItemsPage.test.tsx`, `ItemModal.test.tsx`: izmena (popunjena polja, `PUT`), deaktivacija, oznaka i filter neaktivnih, redovi i paginacija, prazno stanje, pretraga ide na server, decimale sa zarezom se šalju kao brojevi, greška „šifra već postoji” stoji ispod polja.

Testovi lažiraju `fetch` (`mockFetch` odgovara redom poziva, a `mockApi` prema adresi, kad ekran šalje više zahteva odjednom; oba su u `test/render.tsx`), pa ne zahtevaju pokrenut backend, i renderuju sa pravim providerima (`renderRoutes`).

### Testovi

**`Zalihe.Domain.Tests/Tenants/TenantTests.cs`**: unit testovi pravila entiteta, bez baze, za milisekunde. `[Fact]` je jedan slučaj, a `[Theory]` sa `[InlineData]` je isti test sa više ulaza (prazan string, samo razmaci).

**`Zalihe.IntegrationTests/Infrastructure/ZaliheApiFactory.cs`**: pokreće **ceo API u memoriji** (`WebApplicationFactory<Program>`), povezan sa **pravim Postgres-om u Dockeru** (Testcontainers).
- `InitializeAsync()`: podigne kontejner i primeni migracije.
- `ConfigureWebHost()`: podmetne connection string test baze i lažnu WooCommerce prodavnicu (`Shop`). Uključi i forwarded headers, kao u produkciji, i podmetne mali lažni React build (`index.html` i jedan fajl pod `/assets`). Na njima `Hosting/HostingTests.cs` proverava serviranje React-a, keširanje, 404 za API, `Secure` kolačiće iza proxyja i `/health`.
- `DisposeAsync()`: ugasi i obriše kontejner.
- `ApiCollection` (`ICollectionFixture`): **svi testovi dele jedan kontejner**, pa se ne podiže baza za svaki test. Svaki test koristi jedinstven email (`UniqueEmail()`), pa se međusobno ne ometaju.

**`Infrastructure/HttpClientExtensions.cs`**: pomoćne metode da testovi budu kratki i čitljivi:
- `RegisterAsync()`: registruje korisnika kodom iz lažnog emaila i prijavi ga.
- `GetAntiforgeryTokenAsync()`: pozove `me` i izvuče token iz cookie-ja, kao što radi frontend.
- `ReadProblemAsync()`: proveri da je odgovor `problem+json` i pročita ga.

**`Auth/AuthTests.cs`**: 11 testova koji pokrivaju registraciju (uspeh, podrazumevani jezik, zauzet email, kratka lozinka, prazna polja, nepodržan jezik), prijavu (uspeh, pogrešna lozinka), 401 umesto preusmeravanja i odjavu sa tokenom i bez njega. Svaki test prati **Arrange / Act / Assert** i naziv `Metoda_Situacija_OcekivaniRezultat`, pa se iz samog naziva vidi šta se pokvarilo kad test padne.

**`Auth/AccountTests.cs`**: preimenovanje (i da ne dira drugu firmu), prazan i predugačak naziv, ime i jezik, nepodržan jezik, promena lozinke (ostaje prijavljen, radi samo nova), pogrešna trenutna i prekratka nova lozinka, 401 i antiforgery.

---

**`Zalihe.Domain.Tests/Items/ItemTests.cs`**: pravila artikla (skraćivanje teksta, obavezna polja, negativne vrednosti, broj decimala).

**`Zalihe.IntegrationTests/Items/ItemsTests.cs`**: pravljenje, lista, pretraga, paginacija i greške, a pre svega **izolacija firmi**: ista šifra je dozvoljena u različitim firmama, lista, pretraga i kategorije vide samo svoju firmu, a tuđi artikal vraća 404. Pomoćna metoda `CreateSignedInClientAsync()` pravi prijavljenog klijenta koji šalje antiforgery header kao frontend.

**`Zalihe.IntegrationTests/Items/ItemUpdateTests.cs`**: izmena (sopstvena šifra je dozvoljena, tuđa nije), deaktivacija i aktivacija, filter neaktivnih, i izolacija: firma B ne može da izmeni ni deaktivira artikal firme A.

**`Zalihe.IntegrationTests/Items/ItemContractsTests.cs`**: test koji reprodukuje grešku sa `[Range]` i srpskim podešavanjima. Atribut čita direktno, jer test server ne prenosi jezička podešavanja u obradu zahteva, pa bi test preko HTTP-a prolazio i sa greškom.

**`Zalihe.Domain.Tests/Stock/`**: predznaci kretanja, korekcija na prebrojano, stanje kao zbir kretanja i pravila statusa.

**`Zalihe.IntegrationTests/Stock/StockTests.cs`**: prijem, prodaja u minus, korekcija, greške, 10 istovremenih prijema, stanje jednako zbiru kretanja u bazi, istorija, filter po statusu, prodaja 30 dana i vrednost, i izolacija: firma B ne može da upiše kretanje ni vidi istoriju artikla firme A.

**`Zalihe.IntegrationTests/Items/ItemHistoryTests.cs`**: zapis „napravljen” sa korisnikom, izmena sa starim i novim vrednostima, nema zapisa kad se ništa ne promeni, deaktivacija i aktivacija, spajanje i filteri istorije, izolacija firmi.

**`Zalihe.Application.Tests/Imports/`**: prvi testovi u ovom projektu, bez baze: čitanje CSV-a (`;`, zarez, Windows-1250, BOM, navodnici, prazni redovi), prepoznavanje kolona, jedinice, brojevi (uključujući „2.000” u oba formata) i provera reda.

**`Zalihe.IntegrationTests/Imports/ItemImportTests.cs`**: analiza, pregled, uvoz sa početnim stanjem, preskakanje postojećih šifri, Windows-1250 fajl, loši fajlovi, antiforgery i izolacija: šifra druge firme se ne računa kao postojeća.

**`Zalihe.IntegrationTests/Dashboard/DashboardTests.cs`**: vrednost i brojke (neaktivni se ne računaju), redosled hitnosti, poslednja kretanja, prazna firma i izolacija firmi.

**`Zalihe.IntegrationTests/Exports/ExportsTests.cs`**: fajl za Excel (BOM, kolone, decimalni zarez, neaktivni), tekst koji bi Excel izvršio ili podelio, zaglavlja na engleskom, celi dani po beogradskom vremenu, greške perioda, uloge i izolacija firmi.

**`Zalihe.IntegrationTests/Reports/ReportsTests.cs`**: prodato umanjeno za povraćaj i bez starih prodaja, pretraga, kategorija i neaktivni, roba koja stoji (redosled po vrednosti, novi artikli i stare prodaje), vrednost po kategoriji, izolacija firmi. API sve beleži kao „sada”, pa testovi datume pomeraju unazad SQL-om.

**`Zalihe.IntegrationTests/Tenancy/TenantFilterTests.cs`**: svaki entitet sa kolonom `TenantId` mora da implementira `ITenantOwned` i da ima filter, a upit bez postavljene firme mora da baci izuzetak.

**`Zalihe.Domain.Tests/Channels/SalesChannelTests.cs`**: normalizacija adrese prodavnice i prelazi statusa.

**`Zalihe.Domain.Tests/Channels/ItemChannelMappingTests.cs`** i **`Zalihe.Application.Tests/Channels/ProductImportRulesTests.cs`**: veza artikla i proizvoda, i razvrstavanje proizvoda (šifra postoji, nova, već povezan, bez šifre, predugačka, ista šifra dvaput, artikal već povezan sa drugim proizvodom).

**`Zalihe.IntegrationTests/Channels/ProductImportTests.cs`**: lažna prodavnica odgovara po adresi (proizvodi, varijacije, strane). Pregled razvrstava proizvode i ništa ne upisuje; uvoz pravi izabrane artikle sa stanjem iz prodavnice i povezuje postojeće bez izmene; ponovni pregled i ponovni uvoz ne dupliraju ništa; čitanje više strana; greška prodavnice ne upisuje ništa; izolacija firmi (šifra druge firme se ne računa, tuđi kanal je 404); varijacija čuva ID roditelja. Test sa `stock_quantity: null` je otkrio grešku pre prvog pokretanja na pravoj prodavnici.

**`Zalihe.Domain.Tests/Orders/ExternalOrderTests.cs`**: svih sedam slučajeva iz SPEC 6 (nova porudžbina, duplirani događaj, otkazivanje, ponovno aktiviranje, izmena količine, uklonjena stavka, događaji van redosleda), plus status koji još ne skida robu, ista šifra u dva reda, nepovezan proizvod, proizvod povezan kasnije i vraćanje robe istom artiklu posle promene veze.

**`Zalihe.Domain.Tests/Orders/ManualOrderTests.cs`**: ručna porudžbina je potvrđena i skida robu, isti artikal dvaput je jedna stavka, broj `R-0001`, otkazivanje vraća robu, ponovna potvrda je opet skida, isti status dvaput ne menja ništa, sat koji kasni ne zanemaruje promenu, nepoznat status i porudžbina iz prodavnice bacaju izuzetak, a `confirmed` ne skida robu za porudžbinu iz prodavnice.

**`Zalihe.Domain.Tests/Receipts/ReceiptTests.cs`**: nacrt pa proknjižen, redosled stavki, bez stavki i posle knjiženja izuzetak, artikal druge firme, loše količine i cene, ključ dokumenta bez razlike u velikim slovima i razmacima, `ChangePurchasePrice`.

**`Zalihe.IntegrationTests/Orders/OrderProcessingTests.cs`**: `OrderService` protiv prave baze, pozvan kao što će ga zvati pozadinski posao (sopstveni scope, firma postavljena eksplicitno). Prodaja i stanje, duplirani događaj, otkazivanje sa povratom, dodata stavka i izmenjena količina, stariji događaj, nepovezana stavka, porudžbina napravljena pre povezivanja ne skida robu ni kad se kasnije promeni, stanje jednako zbiru kretanja posle niza događaja, pet istovremenih događaja za istu porudžbinu, pet istovremenih događaja za novu porudžbinu (roba skinuta jednom, bez greške) i izolacija: kanal druge firme se odbija. Prodavnicu sa dva povezana proizvoda pravi `Infrastructure/LinkedShop.cs`, zajednički za ove testove i testove webhookova.

**`Zalihe.IntegrationTests/Orders/OrderSyncTests.cs`**: usklađivanje protiv prave baze i lažne prodavnice. Propuštena porudžbina skida robu i pamti vreme usklađivanja, upit traži samo potrebna polja i kreće od povezivanja, porudžbina koju je webhook već primenio ne skida robu ponovo, propušteno otkazivanje vraća robu, drugo usklađivanje kreće od početka prvog minus preklapanje, odbijeni ključevi bacaju grešku i ne pomeraju vreme, prodavnica druge firme se ne dira (izolacija). Zakazivanje za prodavnice više firmi, sa lažnim `IBackgroundJobClient` (NSubstitute), da posao ne bi stvarno krenuo. Brisanje događaja starijih od 30 dana za sve firme.

**`Zalihe.IntegrationTests/Orders/OrdersTests.cs`**: lista porudžbina: najnovije prvo, stavke sa artiklom, jedinicom, naručenim i skinutim, nepovezana stavka, odgovor bez ijednog polja o kupcu; uklonjena stavka se ne prikazuje; porudžbina pre povezivanja nije „nepovezana”; filteri, pretraga (broj, `#broj`, naziv bez obzira na velika slova), paginacija i previše velika strana (400); tuđe porudžbine se ne vide (izolacija); neprijavljen korisnik dobija 401; usklađivanje sačuva vreme naručivanja i nazive proizvoda.

**`Zalihe.IntegrationTests/Orders/ManualOrdersTests.cs`**: pravljenje (stanje, kretanja sa brojem i korisnikom, odgovor), brojevi po firmi, pet istovremenih porudžbina sa različitim brojevima, minus stanje, greške polja (bez stavki, količina 0), artikal druge firme odbijen bez trošenja broja, zaposleni sme, otkazivanje i ponovna potvrda, tuđa porudžbina 404, porudžbina iz prodavnice 409, pretraga po broju i referenci.

**`Zalihe.IntegrationTests/Receipts/ReceiptsTests.cs`**: prijem sa dve stavke (stanje, kretanja, vrednost, `Location`), samo izabrane nabavne cene i upis u istoriju, isti dokument (409, pa dozvoljen, drugi dobavljač i bez broja prolaze), zaposleni bez prava na cene (sme prijem, ne sme cenu, ne vidi vrednost), greške polja bez promene stanja, artikal druge firme, tuđ prijem se ne vidi, lista i pretraga.

**`Zalihe.IntegrationTests/Channels/StockPushTests.cs`**: kretanje i porudžbina označe samo svoje proizvode; slanje ide na pravu adresu za prost proizvod i za varijaciju, sa `manage_stock` i celim stanjem, i skida oznake; stanje vraćeno na poslato se ne šalje; odbijen proizvod ostaje označen; nedostupna prodavnica baca grešku i ostavlja oznake; prodaja zabeležena **dok prodavnica odgovara** ostaje označena; prodavnica druge firme se ne dira. U `ProductImportTests`: pri uvozu se označava samo postojeći artikal, ne novi. **`ItemChannelMappingTests`**: zaokruživanje naniže, i za negativno stanje.

**`Zalihe.IntegrationTests/Webhooks/WebhooksTests.cs`**: ceo put webhooka, sa pravim Hangfire serverom u test hostu (test čeka dok se događaj ne obradi): stanje pada u pozadini, u bazi nema podataka kupca, otkazivanje vraća robu, ista isporuka dvaput skida robu jednom, pogrešan ili nedostajući potpis i telo izmenjeno posle potpisivanja daju 401, tajna druge firme daje 401 (izolacija), ping daje 200 i za nepoznat kanal, nepoznat kanal 404, druge teme i nepotpune porudžbine 200 bez upisa.

**`Zalihe.Application.Tests/Webhooks/WebhookSignatureTests.cs`**: provera potpisa protiv vrednosti izračunate nezavisno (`openssl dgst -sha256 -hmac`), izmenjeno telo, druga tajna, loš base64. **`Zalihe.Domain.Tests/Channels/WebhookEventTests.cs`**: obrada briše grešku, predugačka greška se skraćuje.

**`Zalihe.IntegrationTests/Channels/ChannelsTests.cs`**: povezivanje (Basic autentifikacija sa pravim ključevima), ključevi u bazi nisu čitljivi, svaki odgovor prodavnice daje svoj kod i ništa se ne čuva, loš unos se odbija pre poziva prodavnice, druga prodavnica, opozvani ključevi pa zamena, i izolacija firmi. **Prava prodavnica se nikad ne poziva**: `Infrastructure/FakeShopHandler.cs` zamenjuje mrežu za HTTP klijent „WooCommerce”, a svaki test određuje kako lažna prodavnica odgovara (`RespondWith`) i proverava šta joj je poslato (`Requests`, a tela u `Bodies`, pročitana pri slanju, jer klijent posle zatvori zahtev). Registracija webhookova: dva webhooka sa adresom i tajnom kanala, postojeći se ažuriraju umesto da se dupliraju (tuđi se ne diraju), a ključevi samo za čitanje daju `channel.unauthorized` i ništa se ne čuva.

## 5. Jedan zahtev kroz ceo sistem: registracija

```
Browser: POST /api/auth/register {companyName, email, password}
  │
  ▼  Program.cs pipeline
UseExceptionHandler → UseAuthentication (nema cookie-ja, anoniman) → UseAuthorization
  │
  ▼  MVC
[ApiController] deserializuje JSON u RegisterRequest i proveri [Required] i [EmailAddress]
  │   └─ pad validacije → ApiProblems.FromInvalidModelState → 400 {code: "validation.failed", errors: [...]}
  ▼
CookieAntiforgeryFilter: anoniman zahtev, pa bez provere
  │
  ▼
AuthController.Register → AccountService.RegisterAsync
  │   BEGIN TRANSACTION
  │   INSERT Tenants
  │   UserManager.CreateAsync → hash lozinke, INSERT AspNetUsers
  │   └─ greška → MapIdentityError → transakcija se poništava → 400 sa kodovima
  │   COMMIT
  ▼
SignInManager.SignInAsync → Set-Cookie: zalihe.auth=...
  │
  ▼
204 No Content
```

### Povezivanje prodavnice: zahtev koji izlazi iz aplikacije

Za razliku od registracije, ovde aplikacija sama zove spoljni sistem (prodavnicu), i to **pre** nego što išta sačuva.

```
Browser: POST /api/channels/woocommerce {baseUrl, consumerKey, consumerSecret}
  │   (cookie + X-XSRF-TOKEN header, jer je zahtev autentifikovan cookie-jem)
  ▼
TenantMiddleware: tenant_id iz cookie-ja → TenantContext
  │
  ▼
ChannelsController.ConnectWooCommerce → ChannelService.ConnectWooCommerceAsync
  │   SalesChannel.NormalizeBaseUrl("zrno.rs/") → "https://zrno.rs"   └─ null → 400 channel.url_invalid
  │   ključevi počinju sa ck_ / cs_?                                     └─ ne → 400 channel.keys_invalid
  │   firma već ima WooCommerce? (global filter: samo svoja firma)      └─ da → 400 channel.already_connected
  ▼
ISalesChannelFactory.Create(...) → WooCommerceClient.CheckConnectionAsync
  │   GET https://zrno.rs/wp-json/wc/v3/products?per_page=1   (Basic ck:cs, 20 s timeout)
  │   └─ mreža / 401-403 / 404 / ne-JSON → SalesChannelException(kod) → 400 sa tim kodom, ništa nije sačuvano
  ▼
ICredentialProtector.Protect(JSON ključeva)   (Data Protection, namena Zalihe.SalesChannels.Secrets.v1)
nasumična tajna za webhookove → Protect
  │
  ▼
INSERT SalesChannels (EncryptedCredentials, EncryptedWebhookSecret, Status = Connected)
  │   EnsureNewDataBelongsToCurrentTenant: TenantId mora biti trenutna firma
  ▼
201 Created {id, type, baseUrl, status, ...}   ← bez ključeva
```

Zašto ovakav redosled:
- **Provera pre čuvanja**: korisnik odmah saznaje da ključevi ne rade, a u bazi nikad nema kanala koji nije radio ni jednom.
- **Kodovi umesto poruka**: `channel.unauthorized` frontend prevodi u rečenicu koja kaže šta da proveri. Ista greška kasnije stiže i iz pozadinskih poslova (`LastErrorCode`), pa se prikazuje istim prevodom.
- **Application ne zna za HTTP ni za šifrovanje**: zna samo za `ISalesChannelFactory` i `ICredentialProtector`. U testovima se zato menja samo mreža (`FakeShopHandler`), a sve ostalo radi kao u produkciji.

---

### Webhook: od porudžbine u prodavnici do stanja

```
Kupac naruči → WooCommerce: POST {Webhooks:BaseUrl}/webhooks/woo/{channelId}
  │   X-WC-Webhook-Topic: order.created
  │   X-WC-Webhook-Signature: base64(HMAC-SHA256(telo, tajna kanala))
  ▼
WooCommerceWebhooksController   (bez prijave i antiforgery tokena)
  │   ping? → 200
  │   FindChannelTenantAsync(channelId) → TenantContext.Set(firma)    └─ nema kanala → 404
  ▼
WebhookService.ReceiveAsync
  │   potpis ispravan?                                                └─ ne → 401
  │   order.created / order.updated i telo je porudžbina?            └─ ne → 200, ništa se ne čuva
  │   INSERT WebhookEvents (samo broj, status, vreme i stavke)
  │   IBackgroundJobs.ProcessWebhookEvent(firma, događaj)  → red u šemi hangfire + NOTIFY
  ▼
200 OK   (prodavnica dobija odgovor odmah)

… u pozadini, Hangfire server u istom procesu:
WebhookEventJob.RunAsync(firma, događaj)
  │   TenantContext.Set(firma)
  ▼
WebhookService.ProcessAsync → OrderService.ProcessAsync   (vidi „Porudžbine: primenjuje se samo razlika”)
  │   └─ izuzetak → razlog na događaj, Hangfire pokuša ponovo kasnije
  ▼
WebhookEvent.ProcessedAt = sada
```

Ako webhook ne stigne (server ne radi, prodavnica isključi webhook), porudžbinu najkasnije za 15 minuta pokupi usklađivanje: `OrderSyncJob` → `OrderSyncService` → isti `OrderService.ProcessAsync`.

## 6. Kako se dodaje nova funkcionalnost

Redosled koji važi za svaku funkcionalnost (npr. artikle):

1. **Domain**: entitet sa privatnim setterima i konstruktorom koji čuva pravila, plus unit testovi za ta pravila.
2. **Infrastructure**: `DbSet` i konfiguracija u `AppDbContext`, zatim `dotnet ef migrations add ...`. Entitet sa podacima firme samo implementira `ITenantOwned`, a filter se dodaje sam. `TenantFilterTests` potvrđuje da je to urađeno. U `IAppDbContext` dodati `DbSet` koji servis koristi.
3. **Application**: servis sa metodama slučajeva korišćenja, a greške kao `AppError` sa kodom.
4. **Web**: DTO zahtevi i odgovori sa validacijom preko kodova, zatim tanak kontroler sa `[ProducesResponseType]` za svaki odgovor. Liste uvek imaju paginaciju, pretragu i filtriranje na serveru.
5. **Integracioni testovi**: srećan put, greške i izolacija firmi (firma A ne vidi podatke firme B).
6. **Frontend**: pokrenuti API i `npm run api` (regeneriše klijent), dodati stranicu u `router.tsx` i stavku u `navItems`, prevode u oba JSON fajla (`sr-Latn` i `en`), a za forme i formatiranje testove. Pre rada na UI-ju pročitati DESIGN.md i uporediti ekran sa maketom.
7. Pokrenuti `dotnet test` i frontend testove, pa commitovati.
