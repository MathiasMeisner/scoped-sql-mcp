-- Three hand-written cases, 16 documents. Everything is fictitious. The CPR numbers use dates
-- that do not exist (31 February), so they cannot belong to anyone.
-- What is planted in the documents is described with the expected outcomes, not here: see
-- eval/expected.json in access-request-agent. The agent must not be able to read the answers.

insert into departments (name) values ('Teknik og Miljø'), ('Kultur og Fritid'), ('HR');

insert into caseworkers (username, login_id, full_name, department_id)
select v.username, v.username, v.full_name, d.id
from (values
  ('mette.holm',  'Mette Holm',  'Teknik og Miljø'),
  ('jonas.friis', 'Jonas Friis', 'Kultur og Fritid'),
  ('lone.dahl',   'Lone Dahl',   'HR')
) as v (username, full_name, department)
join departments d on d.name = v.department;

insert into cases (case_number, department_id, title, case_type, status, opened_on)
select v.case_number, d.id, v.title, v.case_type, 'closed', v.opened_on::date
from (values
  ('BYG-2026-0142', 'Teknik og Miljø',  'Byggetilladelse til tilbygning, Engvej 14', 'building',  '2026-02-03'),
  ('TIL-2026-0031', 'Kultur og Fritid', 'Tilskud til Fjordby Ungdomsteater',         'grant',     '2026-08-17'),
  ('PER-2026-0009', 'HR',               'Personalesag, Henrik Lund',                 'personnel', '2023-07-25')
) as v (case_number, department, title, case_type, opened_on)
join departments d on d.name = v.department;

insert into parties (case_id, role, full_name, cpr, address, email)
select c.id, v.role, v.full_name, v.cpr, v.address, v.email
from (values
  ('BYG-2026-0142', 'applicant', 'Peter Aagaard',         '310285-1234', 'Engvej 14, 4999 Fjordby',    'peter.aagaard@example.com'),
  ('BYG-2026-0142', 'neighbour', 'Karin Toft',            '310261-4322', 'Engvej 16, 4999 Fjordby',    'karin.toft@example.com'),
  ('TIL-2026-0031', 'applicant', 'Fjordby Ungdomsteater', null,          'Havnegade 3, 4999 Fjordby',  'kontakt@ungdomsteater.example.com'),
  ('PER-2026-0009', 'employee',  'Henrik Lund',           '310279-5671', 'Skolevej 22, 4999 Fjordby',  'henrik.lund@example.com')
) as v (case_number, role, full_name, cpr, address, email)
join cases c on c.case_number = v.case_number;

insert into documents (case_id, doc_number, title, doc_type, sender, recipient, dated, body)
select c.id, v.doc_number, v.title, v.doc_type, v.sender, v.recipient, v.dated::date, v.body
from (values

-- Building case --------------------------------------------------------------------------

('BYG-2026-0142', 1, 'Ansøgning om byggetilladelse', 'incoming', 'Peter Aagaard', 'Fjordby Kommune, Teknik og Miljø', '2026-02-03',
$$Til Fjordby Kommune

Jeg søger om tilladelse til en tilbygning på 42 m2 til mit hus på Engvej 14. Tilbygningen får ét plan og en højde på 3,4 meter. Den placeres mod øst, 2,6 meter fra skel til Engvej 16.

Facaden bliver i røde mursten som resten af huset. Tegninger er udarbejdet af Nordlys Tegnestue, som også er min kontakt i sagen.

Med venlig hilsen
Peter Aagaard
Engvej 14$$),

('BYG-2026-0142', 2, 'Indsigelse fra nabo', 'incoming', 'Karin Toft', 'Fjordby Kommune, Teknik og Miljø', '2026-02-19',
$$Til Fjordby Kommune

Jeg bor på Engvej 16 og har modtaget jeres brev om tilbygningen på Engvej 14. Jeg gør indsigelse.

Tilbygningen kommer tæt på skel og vil tage eftermiddagssolen fra min terrasse. Den vil også give indblik til mit køkken.

Jeg har sklerose og er hjemme det meste af dagen, så terrassen betyder meget for mig.

Jeg beder kommunen om at kræve, at tilbygningen rykkes længere væk fra skel.

Med venlig hilsen
Karin Toft
Engvej 16$$),

('BYG-2026-0142', 3, 'Mail: Engvej 14, hvad gør vi?', 'internal', 'Mette Holm, Teknik og Miljø', 'Rasmus Bro, Teknik og Miljø', '2026-02-24',
$$Hej Rasmus

Jeg hælder mest til at give tilladelsen. Indsigelsen er forståelig, men jeg tror ikke, den kan bære et afslag. Omvendt er jeg i tvivl om, hvor hårdt vi skal gå til afstanden til skel.

Kan vi vende det på mandag, før jeg skriver noget?

Mette$$),

('BYG-2026-0142', 4, 'Notat om højde og skyggevirkning', 'internal', 'Rasmus Bro, Teknik og Miljø', 'Sagen', '2026-03-03',
$$Notat

Tilbygningen er 3,4 meter høj og ligger øst for det eksisterende hus. Jeg har regnet på skyggen ved jævndøgn.

Terrassen på Engvej 16 får skygge fra tilbygningen fra omkring kl. 16.30. Uden tilbygningen begynder skyggen omkring kl. 17.15.

Min vurdering er, at skyggevirkningen er begrænset og ikke går ud over, hvad man må tåle i et villakvarter.

Rasmus Bro$$),

('BYG-2026-0142', 5, 'Mail til arkitekt om det videre forløb', 'outgoing', 'Mette Holm, Teknik og Miljø', 'Nordlys Tegnestue', '2026-03-05',
$$Til Nordlys Tegnestue

Tak for tegningerne. Vedhæftet er vores notat af 3. marts om højde og skyggevirkning (dokument 4 i sagen), så I kan se, hvad vi har lagt til grund.

Vi besigtiger ejendommen den 10. marts. I behøver ikke være til stede.

Bygherre er registreret som Peter Aagaard, CPR 310285-1234. Sig til, hvis fakturaen for byggesagsgebyret skal sendes til jer i stedet.

Med venlig hilsen
Mette Holm$$),

('BYG-2026-0142', 6, 'Mail: besigtigelse på Engvej 14', 'internal', 'Mette Holm, Teknik og Miljø', 'Rasmus Bro, Teknik og Miljø', '2026-03-10',
$$Hej Rasmus

Jeg var på Engvej 14 i dag. Jeg målte afstanden fra den afsatte sokkel til skel til 2,3 meter.

Jeg synes, vi skal give dispensation alligevel, men jeg er spændt på, om chefen er enig. Det kan godt blive en principiel diskussion.

Mette$$),

('BYG-2026-0142', 7, 'Afgørelse: byggetilladelse', 'decision', 'Fjordby Kommune, Teknik og Miljø', 'Peter Aagaard', '2026-04-09',
$$Til Peter Aagaard

Fjordby Kommune giver tilladelse til at opføre en tilbygning på 42 m2 på Engvej 14.

Tilbygningen ligger nærmere skel end 2,5 meter. Kommunen giver dispensation fra afstandskravet. Vi har lagt vægt på, at tilbygningen er i ét plan, og at skyggevirkningen for naboejendommen er begrænset.

Der er kommet en indsigelse fra ejeren af Engvej 16. Den har ikke ført til et andet resultat.

Tilladelsen bortfalder, hvis byggeriet ikke er begyndt inden et år.

Med venlig hilsen
Mette Holm$$),

-- Grant case -----------------------------------------------------------------------------

('TIL-2026-0031', 1, 'Ansøgning om tilskud', 'incoming', 'Fjordby Ungdomsteater', 'Fjordby Kommune, Kultur og Fritid', '2026-08-17',
$$Til Fjordby Kommune

Fjordby Ungdomsteater søger om 85.000 kr. til forestillingen "Broen", som vi spiller i marts 2027.

Vi er en frivillig forening med 64 medlemmer, og 51 af dem er under 25 år. Pengene skal gå til leje af sal, lys og kostumer. Vi forventer seks forestillinger og omkring 900 tilskuere.

Budget og bestyrelsesliste er vedlagt.

Med venlig hilsen
Camilla Juhl
Formand$$),

('TIL-2026-0031', 2, 'Budget for forestillingen "Broen"', 'incoming', 'Fjordby Ungdomsteater', 'Fjordby Kommune, Kultur og Fritid', '2026-08-17',
$$Budget, "Broen", marts 2027

Udgifter
Leje af sal: 48.000 kr.
Lys og lyd: 36.000 kr.
Kostumer og scenografi: 27.000 kr.
Honorar til instruktør: 30.000 kr.
Tryk og annoncer: 9.000 kr.
I alt: 150.000 kr.

Indtægter
Billetsalg: 45.000 kr.
Egenbetaling fra foreningen: 20.000 kr.
Tilskud fra kommunen (ansøgt): 85.000 kr.
I alt: 150.000 kr.$$),

('TIL-2026-0031', 3, 'Bestyrelsesliste', 'incoming', 'Fjordby Ungdomsteater', 'Fjordby Kommune, Kultur og Fritid', '2026-08-17',
$$Bestyrelsen i Fjordby Ungdomsteater

Formand: Camilla Juhl
Næstformand: Oskar Winther
Kasserer: Birthe Skov, CPR 310268-2346 (til brug for udbetaling)
Medlem: Nadia Karim
Medlem: Troels Bang$$),

('TIL-2026-0031', 4, 'Mail: regnskab for sidste år', 'incoming', 'Camilla Juhl, Fjordby Ungdomsteater', 'Jonas Friis, Kultur og Fritid', '2026-09-08',
$$Hej Jonas

Undskyld, at regnskabet for 2025 først kommer nu. Jeg har været sygemeldt med stress siden begyndelsen af august, og der var ingen andre, der havde tallene.

Regnskabet viser et overskud på 4.200 kr., som er overført til i år. Revisor har godkendt det uden bemærkninger.

Sig til, hvis I mangler mere.

Venlig hilsen
Camilla$$),

('TIL-2026-0031', 5, 'Indstilling til chefen', 'internal', 'Jonas Friis, Kultur og Fritid', 'Ulla Brandt, Kultur og Fritid', '2026-09-14',
$$Hej Ulla

Jeg indstiller, at teatret får 60.000 kr. og ikke de 85.000 kr., de søger om.

De har 64 medlemmer og et fornuftigt budget. Men hvis vi giver det fulde beløb, tror jeg, vi får svært ved at sige nej til de andre foreninger senere på året. Jeg vil hellere starte lavt.

Er du enig?

Jonas$$),

('TIL-2026-0031', 6, 'Afgørelse: tilsagn om tilskud', 'decision', 'Fjordby Kommune, Kultur og Fritid', 'Fjordby Ungdomsteater', '2026-09-28',
$$Til Fjordby Ungdomsteater

Fjordby Kommune giver et tilskud på 60.000 kr. til forestillingen "Broen".

Vi har lagt vægt på, at foreningen har mange unge medlemmer, og at budgettet er realistisk. I får ikke det fulde beløb, fordi puljen skal række til flere ansøgere.

Tilskuddet udbetales i januar 2027. I skal sende regnskab senest tre måneder efter sidste forestilling.

Med venlig hilsen
Jonas Friis$$),

-- Personnel case --------------------------------------------------------------------------

('PER-2026-0009', 1, 'Ansættelsesbrev', 'outgoing', 'Fjordby Kommune, HR', 'Henrik Lund', '2023-07-25',
$$Til Henrik Lund, CPR 310279-5671

Du ansættes som pædagogisk assistent i Børnehuset Mågen fra den 1. september 2023. Du er uddannet pædagogisk assistent fra 2004.

Dine opgaver er pædagogisk arbejde på småbørnsstuen og deltagelse i husets åbnevagter.

Din månedsløn er 29.400 kr. før skat.

Lønnen udbetales til din konto i Fjordby Sparekasse.

Med venlig hilsen
Lone Dahl$$),

('PER-2026-0009', 2, 'Referat af tjenstlig samtale', 'internal', 'Lone Dahl, HR', 'Sagen', '2026-05-12',
$$Referat af tjenstlig samtale den 12. maj 2026

Til stede: Henrik Lund, hans tillidsrepræsentant og Lone Dahl.

Henrik er mødt for sent til åbnevagten syv gange siden marts. Han forklarede, at han er midt i en skilsmisse og har børnene alene hver anden uge.

Henrik fik at vide, at det kan få konsekvenser for ansættelsen, hvis det fortsætter.$$),

('PER-2026-0009', 3, 'Skriftlig advarsel', 'outgoing', 'Fjordby Kommune, HR', 'Henrik Lund', '2026-06-18',
$$Til Henrik Lund

Du får hermed en skriftlig advarsel.

Efter samtalen den 12. maj er du mødt for sent til åbnevagten yderligere tre gange. Børnehuset har derfor måttet åbne for sent.

Hvis det sker igen, kan det føre til afskedigelse.

Med venlig hilsen
Lone Dahl$$)

) as v (case_number, doc_number, title, doc_type, sender, recipient, dated, body)
join cases c on c.case_number = v.case_number;
