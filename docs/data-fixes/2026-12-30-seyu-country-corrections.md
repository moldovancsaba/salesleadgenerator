# Seyu country corrections, 2026-12-30 (issue #428)

Production data change, approved by the repository owner. 58 Seyu leads from July 2026 were stored with country and region `US`, the default value described in `2026-09-26-country-corrections.md`. They have no address, so `GET /api/admin/data-hygiene/country` could not find them. They showed up when their facts were copied to the home client of the hub.

Rule: the website ends in another country's own code, and the lead's league or name agrees with that country. A website ending alone is not proof.

Each lead, one at a time:
1. A fresh `GET` confirmed the stored country was still `US` and the website still had that ending.
2. A `PUT` set `country` and `region` and appended a note. `lastResearchedAt` kept its value (the creation date where there was none).
3. A fresh `GET` confirmed both values, and that name, website, stage, league, city, score, tags, sales text, owner, earlier notes and the number of contacts were unchanged.

All 58 rows are fixed and verified. The hub copies take the new country with the next refresh of changed facts (every 6 hours).

Left as they are: Rugby Europe (`.eu` names no country) and four entries that are news articles, not organisations. Also not touched: clubs with a `.com` website that have the same wrong `US`, for example Arsenal FC and Juventus FC.

Rollback: set `country` and `region` back to `US` for the ids below.

| Lead id | Lead | Was | Now | Website | League |
|---|---|---|---|---|---|
| `6a638a5a4a86afe5afe62ba9` | Saudi Pro League | US | SA | `www.spl.com.sa` | Saudi Pro League |
| `6a640b304e94ff3e6838bd7c` | Big Bash League (BBL) | US | AU | `www.bigbash.com.au` | Tier 1 domestic |
| `6a5f786ec601a6767970474b` | AC Sparta Praha | US | CZ | `www.spartapraha.cz` | Czech First League |
| `6a5f786fc601a6767970474f` | Saudi Arabian Olympic Committee | US | SA | `www.olympic.sa` | National |
| `6a5f7870c601a67679704751` | UAE National Olympic Committee | US | AE | `www.olympic.ae` | National |
| `6a5f7871c601a67679704753` | Qatar Olympic Committee | US | QA | `www.olympic.qa` | National |
| `6a5f7884c601a67679704755` | Hungarian Basketball Federation | US | HU | `www.hunbasket.hu` | FIBA Europe |
| `6a5f7898c601a67679704757` | Polish Basketball Federation | US | PL | `www.pzkosz.pl` | FIBA Europe |
| `6a5f7898c601a67679704759` | Czech Basketball Federation | US | CZ | `www.czbb.cz` | FIBA Europe |
| `6a5f7899c601a6767970475b` | Lithuanian Basketball Federation | US | LT | `www.basketball.lt` | FIBA Europe |
| `6a5f789ac601a6767970475d` | Latvian Basketball Association | US | LV | `www.basket.lv` | FIBA Europe |
| `6a5f78c0c601a6767970475f` | Spanish Handball Federation | US | ES | `www.rfebm.es` | European Championships |
| `6a5f78c0c601a67679704761` | Egyptian Handball Federation | US | EG | `www.ehf.com.eg` | African Championships |
| `6a5f78c1c601a67679704763` | Tunisian Handball Federation | US | TN | `www.handball.tn` | African Championships |
| `6a5f78d8c601a6767970476b` | Meshkov Brest | US | BY | `www.handball.brest.by` | Belarusian Championship |
| `6a5f780bc601a67679704709` | Aalborg Håndbold | US | DK | `www.aalborghaandbold.dk` | Håndboldligaen |
| `6a5f780bc601a6767970470b` | SG Flensburg-Handewitt | US | DE | `www.sg-flensburg-handewitt.de` | Handball Bundesliga |
| `6a5f780cc601a6767970470d` | Füchse Berlin | US | DE | `www.fuechse-berlin.de` | Handball Bundesliga |
| `6a5f780dc601a67679704711` | Alvark Tokyo | US | JP | `www.alvark-tokyo.jp` | B.League |
| `6a5f780ec601a67679704715` | Anyang KGC | US | KR | `www.kgc.or.kr` | KBL |
| `6a5f780fc601a67679704717` | Seoul SK Knights | US | KR | `www.skknights.co.kr` | KBL |
| `6a5f7810c601a67679704719` | Philippine TNT | US | PH | `www.pba.ph` | PBA |
| `6a5f7833c601a67679704727` | HC Meshkov Brest | US | BY | `www.handball.brest.by` | Belarusian Championship |
| `6a5f7850c601a6767970472d` | Rosenborg BK | US | NO | `www.rbk.no` | Eliteserien |
| `6a5f7850c601a6767970472f` | Malmö FF | US | SE | `www.mff.se` | Allsvenskan |
| `6a5f7851c601a67679704731` | FC Basel | US | CH | `www.fcb.ch` | Swiss Super League |
| `6a5f7852c601a67679704733` | BSC Young Boys | US | CH | `www.bscyb.ch` | Swiss Super League |
| `6a5f7852c601a67679704735` | Red Bull Salzburg | US | AT | `www.redbullsalzburg.at` | Austrian Bundesliga |
| `6a5f7854c601a6767970473b` | FC Copenhagen | US | DK | `www.fck.dk` | Danish Superliga |
| `6a5f7855c601a6767970473d` | AEK Athens | US | GR | `www.aekfc.gr` | Super League Greece |
| `6a5f7855c601a6767970473f` | Partizan Belgrade | US | RS | `www.partizan.rs` | Serbian SuperLiga |
| `6a5f786bc601a67679704741` | Ferencvárosi TC | US | HU | `www.fradi.hu` | NB I |
| `6a5f786cc601a67679704743` | GNK Dinamo Zagreb | US | HR | `gnkdinamo.hr` | Croatian HNL |
| `6a5f786dc601a67679704747` | Lech Poznań | US | PL | `www.lechpoznan.pl` | Ekstraklasa |
| `6a5f786ec601a67679704749` | SK Slavia Praha | US | CZ | `www.slavia.cz` | Czech First League |
| `6a5f7748a16e95eac31ef313` | SC Magdeburg | US | DE | `www.sc-magdeburg.de` | Handball Bundesliga |
| `6a5f7749a16e95eac31ef317` | Al Nassr FC | US | SA | `alnassr.sa` | Saudi Pro League |
| `6a5f7749a16e95eac31ef319` | Al Ittihad Club | US | SA | `www.ittihadclub.sa` | Saudi Pro League |
| `6a5f774ba16e95eac31ef31f` | Kolkata Knight Riders | US | IN | `www.kkr.in` | IPL |
| `6a5f7765a16e95eac31ef321` | Veszprém KC | US | HU | `veszpremhandball.hu` | Nemzeti Bajnokság I |
| `6a5f7766a16e95eac31ef325` | RK Vardar | US | MK | `www.rkvardar.mk` | Macedonian Super League |
| `6a5f7767a16e95eac31ef327` | PPD Zagreb | US | HR | `www.rk-zagreb.hr` | Croatian Premier League |
| `6a5f7768a16e95eac31ef32b` | Al Ahli Saudi FC | US | SA | `www.ahsa.sa` | Saudi Pro League |
| `6a5f776aa16e95eac31ef32f` | Esteghlal FC | US | IR | `www.esteghlalfc.ir` | Persian Gulf Pro League |
| `6a5f779ca16e95eac31ef347` | Delhi Capitals | US | IN | `www.delhicapitals.in` | IPL |
| `6a5f779ca16e95eac31ef349` | Punjab Kings | US | IN | `www.punjabkingsipl.in` | IPL |
| `6a5f77bfa16e95eac31ef355` | Yomiuri Giants | US | JP | `www.giants.jp` | NPB |
| `6a5f77c0a16e95eac31ef357` | Hanshin Tigers | US | JP | `www.hanshintigers.jp` | NPB |
| `6a5f77c0a16e95eac31ef359` | Fukuoka SoftBank Hawks | US | JP | `www.softbankhawks.co.jp` | NPB |
| `6a5f77c1a16e95eac31ef35d` | Perth Scorchers | US | AU | `www.perthscorchers.com.au` | BBL |
| `6a5f77c2a16e95eac31ef35f` | Melbourne Stars | US | AU | `www.melbournestars.com.au` | BBL |
| `6a5f77c3a16e95eac31ef361` | Sydney Sixers | US | AU | `www.sydneysixers.com.au` | BBL |
| `6a5f77f0a16e95eac31ef377` | Kerala Blasters | US | IN | `www.keralablastersfc.in` | Indian Super League |
| `6a5f77f3d02baf160f1e00b5` | Chiba Jets | US | JP | `www.chibajets.jp` | B.League |
| `6a5f780ac601a67679704707` | Celje Pivovarna Laško | US | SI | `www.rk-celje.si` | Slovenian First League |
| `6a5f6ea33a49b229e927ad4a` | Paris Saint-Germain | US | FR | `www.psg.fr` | Ligue 1 |
| `6a5f6ea43a49b229e927ad50` | Inter Milan | US | IT | `www.inter.it` | Serie A |
| `6a5f7747a16e95eac31ef311` | THW Kiel | US | DE | `www.thw-handball.de` | Handball Bundesliga |
