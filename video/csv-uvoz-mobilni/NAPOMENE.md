# Uvoz iz CSV-a na telefonu: napomene

- Isti tok, naslov i natpisi kao `csv-uvoz`, ali u mobilnom prikazu. Podaci su iz istog `../csv-uvoz/demo-artikli.csv`.
- Prozor je `MOBILE` iz `lib/record.js`: 390x580 kao `PHONE`, isti okvir i ista veličina teksta kao u klipovima Porudžbina i Povezivanje, ali sa emulacijom telefona (isMobile, hasTouch) i na 3x. Snimak je 1170x1740 i smanjuje se na ekran 780x1160. Emulacija telefona sama vraća razmeru na 1, pa kontekst dobija i `deviceScaleFactor: 3` (uz `--force-device-scale-factor=3`); tek tada je snimak oštar.
- Dodir na „CSV fajl” otvara izbor fajla, a fajl se predaje odmah (Playwright `filechooser`), pa se sistemski prozor telefona ne vidi.
- Korak Kolone je na telefonu dugačka forma: prepoznate kolone se pokazuju u punoj brzini, a skrol do dugmeta Proveri i potvrda su ubrzani 2x (scena „Provera”). Izbor fajla je ubrzan 1,5x.
- Pregled tabele u koraku Kolone na telefonu odseca treću kolonu („C · STANJ…”, ostatak je skrolovanjem udesno). Vidi se samo u prolazu.
- Prvi natpis se sklanja čim počne korak Kolone: dugmad Proveri i „Uvezi 15 artikala” su poslednji red stranice, ne mogu da se podignu iznad natpisa i natpis bi ih pokrio.
- Na kraju se lista spušta do prvog novog artikla (Haljina letnja, teget – M), jer novi artikli po azbučnom redu nisu na vrhu. Pre toga se trag dodira pomera u prazan deo zaglavlja, da ne pokriva red.
- Kad se uvoz završi, broj u „Uvezeno je … artikala” kratko broji do 15 (animacija aplikacije), a lista na trenutak pokaže 42 pre 57 (osvežavanje). Ništa nije menjano u aplikaciji.
