# Demo „Kako radi“: napomene

- Pre snimanja: nov WooCommerce ključ u `video/.tmp/wc-setup.txt` (izlaz komande `docker compose run --rm wpcli bash /scripts/setup.sh`). Skripta njime zamenjuje ključeve kanala u demo firmi, jer su ključevi kopirani iz firme „Nit“ šifrovani Data Protection ključem drugog računara. Zamena ključeva prepravlja i webhookove test prodavnice, pa oni posle pokazuju na demo firmu.
- Porudžbina „sa sajta“ se pravi preko wp-cli (`wc_create_order`, plaćanje pouzećem, status „U obradi“) dok kamera ne snima; deo kada čeka je isečen. Kupac nema ime ni adresu.
- Čekanje da stanje stigne do prodavnice (posle ručne porudžbine) je isečeno.
- Stanje u prodavnici se pre snimanja vraća na 8, da se slaže sa seed-om.
- Adresa kanala je prikazana kao `nit.rs`. Traka adrese pregledača se ne vidi, pa se ne vidi ni `localhost:8080` na sajtu.
- Broj porudžbine sa sajta (#105 i dalje) je manji od seed-ovanih (#1146), jer test prodavnica broji svoje porudžbine.
- Snima se u prozoru 1440x810 na 16/9 (`DEMO` u `lib/record.js`), pa je snimak 2560x1440 (oštar preko celog ekrana na 2K monitoru), a tekst aplikacije je krupan kao u prozoru od 1440 px. Završna kartica se pravi u istoj rezoluciji.
