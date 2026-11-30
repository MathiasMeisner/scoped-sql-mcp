-- Deterministic seed data (fixed random seed). Same input, same database, every time.
-- All names, companies, emails and phone numbers are fictitious. Emails use example.com.
-- Dataset "as of" date: 2026-11-25. Nothing is dated after that.

select setseed(0.42);

create function pg_temp.ascii_slug(t text) returns text
language sql immutable
as $$ select replace(replace(replace(lower(t), 'æ', 'ae'), 'ø', 'oe'), 'å', 'aa') $$;

-- Teams and employees (fixed, so tests and evals can refer to them by name) ----------

insert into teams (name, region) values
  ('Kundeservice Øst',  'Øst'),
  ('Kundeservice Vest', 'Vest'),
  ('Erhverv',           'Hele landet');

-- login_id = username: in the Keycloak test realm the token carries the username.
insert into employees (username, login_id, full_name, email, role, team_id)
select e.username, e.username, e.full_name, e.username || '@example.com', e.role, t.id
from (values
  ( 1, 'karen.vinther',    'Karen Vinther',    'team_lead', 'Kundeservice Øst'),
  ( 2, 'ali.hassan',       'Ali Hassan',       'agent',     'Kundeservice Øst'),
  ( 3, 'sofie.lind',       'Sofie Lind',       'agent',     'Kundeservice Øst'),
  ( 4, 'jakob.borg',       'Jakob Borg',       'agent',     'Kundeservice Øst'),
  ( 5, 'nanna.friis',      'Nanna Friis',      'agent',     'Kundeservice Øst'),
  ( 6, 'emil.storm',       'Emil Storm',       'agent',     'Kundeservice Øst'),
  ( 7, 'per.bundgaard',    'Per Bundgaard',    'team_lead', 'Kundeservice Vest'),
  ( 8, 'maja.kjaer',       'Maja Kjær',        'agent',     'Kundeservice Vest'),
  ( 9, 'oliver.skov',      'Oliver Skov',      'agent',     'Kundeservice Vest'),
  (10, 'laerke.brandt',    'Lærke Brandt',     'agent',     'Kundeservice Vest'),
  (11, 'tobias.lauridsen', 'Tobias Lauridsen', 'agent',     'Kundeservice Vest'),
  (12, 'ida.vestergaard',  'Ida Vestergaard',  'agent',     'Kundeservice Vest'),
  (13, 'helle.bach',       'Helle Bach',       'team_lead', 'Erhverv'),
  (14, 'kasper.munk',      'Kasper Munk',      'agent',     'Erhverv'),
  (15, 'amalie.toft',      'Amalie Toft',      'agent',     'Erhverv'),
  (16, 'simon.hjort',      'Simon Hjort',      'agent',     'Erhverv'),
  (17, 'birgitte.krag',    'Birgitte Krag',    'finance',   null),
  (18, 'morten.lykke',     'Morten Lykke',     'finance',   null)
) as e(n, username, full_name, role, team_name)
left join teams t on t.name = e.team_name
order by e.n;

insert into products (code, name, category, segment, monthly_price) values
  ('MOB-S',   'Mobil Basis',            'mobile',    'private',   99.00),
  ('MOB-M',   'Mobil Fri Data',         'mobile',    'private',  179.00),
  ('MOB-L',   'Mobil Fri Data EU',      'mobile',    'private',  249.00),
  ('BB-100',  'Bredbånd 100/100',       'broadband', 'private',  249.00),
  ('BB-500',  'Bredbånd 500/500',       'broadband', 'private',  299.00),
  ('BB-1000', 'Bredbånd 1000/1000',     'broadband', 'private',  349.00),
  ('TV-S',    'TV Lille Pakke',         'tv',        'private',  199.00),
  ('TV-L',    'TV Stor Pakke',          'tv',        'private',  449.00),
  ('BIZ-MOB', 'Erhverv Mobil',          'mobile',    'business', 199.00),
  ('BIZ-BB',  'Erhverv Fiber 1000',     'broadband', 'business', 599.00),
  ('BIZ-TV',  'Erhverv TV til kantine', 'tv',        'business', 399.00);

-- Lookup lists for generated data ---------------------------------------------------

create temp table seed_first_names as
select ord::int as id, name from unnest(array[
  'Anne','Mette','Kirsten','Hanne','Susanne','Lene','Camilla','Sofie','Emma','Ida',
  'Freja','Louise','Maria','Julie','Line','Peter','Jens','Lars','Michael','Henrik',
  'Søren','Thomas','Martin','Anders','Rasmus','Mads','Jonas','Frederik','Mikkel','Niels'
]) with ordinality as t(name, ord);

create temp table seed_last_names as
select ord::int as id, name from unnest(array[
  'Nielsen','Jensen','Hansen','Pedersen','Andersen','Christensen','Larsen','Sørensen',
  'Rasmussen','Jørgensen','Petersen','Madsen','Kristensen','Olsen','Thomsen',
  'Christiansen','Poulsen','Johansen','Møller','Mortensen','Holm','Lund','Dahl','Bech','Krogh'
]) with ordinality as t(name, ord);

create temp table seed_streets as
select ord::int as id, name from unnest(array[
  'Vestergade','Nørregade','Søndergade','Østergade','Algade','Skolevej','Kirkevej','Engvej',
  'Birkevej','Bøgevej','Møllevej','Stationsvej','Parkvej','Strandvejen','Industrivej'
]) with ordinality as t(name, ord);

create temp table seed_trades as
select ord::int as id, name from unnest(array[
  'Tømrer','VVS','El','Rengøring','Revision','Bageri','Auto','Maler','Transport','Design'
]) with ordinality as t(name, ord);

create temp table seed_places (id int primary key, city text, postal_code text, region text);
insert into seed_places values
  ( 1, 'København Ø',  '2100', 'east'), ( 2, 'København NV', '2400', 'east'),
  ( 3, 'Frederiksberg','2000', 'east'), ( 4, 'Valby',        '2500', 'east'),
  ( 5, 'Roskilde',     '4000', 'east'), ( 6, 'Køge',         '4600', 'east'),
  ( 7, 'Næstved',      '4700', 'east'), ( 8, 'Holbæk',       '4300', 'east'),
  ( 9, 'Hillerød',     '3400', 'east'), (10, 'Slagelse',     '4200', 'east'),
  (11, 'Ringsted',     '4100', 'east'), (12, 'Helsingør',    '3000', 'east'),
  (13, 'Aarhus C',     '8000', 'west'), (14, 'Aalborg',      '9000', 'west'),
  (15, 'Odense C',     '5000', 'west'), (16, 'Esbjerg',      '6700', 'west'),
  (17, 'Vejle',        '7100', 'west'), (18, 'Kolding',      '6000', 'west'),
  (19, 'Horsens',      '8700', 'west'), (20, 'Herning',      '7400', 'west'),
  (21, 'Randers',      '8900', 'west'), (22, 'Silkeborg',    '8600', 'west'),
  (23, 'Svendborg',    '5700', 'west'), (24, 'Viborg',       '8800', 'west');

create temp table seed_case_templates (id int primary key, category text, subject text, description text);
insert into seed_case_templates values
  ( 1, 'billing',      'Spørgsmål til regning',     'Kunden forstår ikke, hvorfor regningen for sidste måned er højere end normalt.'),
  ( 2, 'billing',      'Dobbelt opkrævning',        'Kunden mener at være trukket to gange for samme periode og ønsker beløbet refunderet.'),
  ( 3, 'billing',      'Ønsker betalingsaftale',    'Kunden har svært ved at betale den seneste regning og spørger til en afdragsordning.'),
  ( 4, 'technical',    'Ustabilt bredbånd',         'Forbindelsen falder ud flere gange om dagen, især om aftenen. Routeren er genstartet uden effekt.'),
  ( 5, 'technical',    'Ingen dækning indendørs',   'Kunden har dårlig mobildækning i hjemmet. Udendørs virker det fint.'),
  ( 6, 'technical',    'TV-boks starter ikke',      'TV-boksen hænger på opstartsbilledet. Kunden har prøvet at tage strømmen.'),
  ( 7, 'technical',    'Langsom hastighed',         'Målt hastighed ligger langt under det, abonnementet lover.'),
  ( 8, 'cancellation', 'Ønsker opsigelse',          'Kunden vil opsige sit abonnement på grund af prisen.'),
  ( 9, 'cancellation', 'Opsigelse ved udlandsflytning', 'Kunden flytter til udlandet og ønsker alle abonnementer opsagt.'),
  (10, 'cancellation', 'Fortryder opsigelse',       'Kunden har opsagt, men vil gerne fortsætte, hvis der kan gives et bedre tilbud.'),
  (11, 'moving',       'Flytning af bredbånd',      'Kunden flytter og ønsker bredbåndet flyttet med til den nye adresse.'),
  (12, 'moving',       'Ny adresse',                'Kunden har fået ny adresse og beder om at få den opdateret.'),
  (13, 'other',        'Spørgsmål til vilkår',      'Kunden spørger til bindingsperiode og opsigelsesvarsel.'),
  (14, 'other',        'Klage over ventetid',       'Kunden er utilfreds med lang ventetid i telefonen ved sidste henvendelse.'),
  (15, 'other',        'Ønsker ekstra SIM-kort',    'Kunden ønsker et ekstra datakort til sin tablet.');

-- Customers ---------------------------------------------------------------------------
-- random() is computed per row in a materialized CTE, then joined to the lookup lists.

with r as (
  select g,
    1 + floor(random() * (select count(*) from seed_first_names))::int as fn_id,
    1 + floor(random() * (select count(*) from seed_last_names))::int  as ln_id,
    1 + floor(random() * (select count(*) from seed_streets))::int     as st_id,
    1 + floor(random() * (select count(*) from seed_places))::int      as pl_id,
    1 + floor(random() * (select count(*) from seed_trades))::int      as tr_id,
    1 + floor(random() * 3)::int                                       as suffix_id,
    1 + floor(random() * 150)::int                                     as house_no,
    random() < 0.15                                                    as is_business,
    date '1945-01-01' + floor(random() * (date '2006-01-01' - date '1945-01-01'))::int as dob,
    timestamptz '2019-01-01 09:00+01'
      + random() * (timestamptz '2026-11-01 09:00+01' - timestamptz '2019-01-01 09:00+01') as created_at,
    20000000 + floor(random() * 80000000)::int                         as phone_no
  from generate_series(1, 2000) as g
)
insert into customers (customer_number, full_name, email, phone, date_of_birth,
                       street, postal_code, city, segment, team_id, created_at)
select
  'C' || lpad(r.g::text, 6, '0'),
  case when r.is_business
       then ln.name || ' ' || tr.name || ' ' || (array['ApS', 'A/S', 'I/S'])[r.suffix_id]
       else fn.name || ' ' || ln.name end,
  case when r.is_business
       then 'kontakt.c' || r.g || '@example.com'
       else pg_temp.ascii_slug(fn.name) || '.' || pg_temp.ascii_slug(ln.name) || r.g || '@example.com' end,
  '+45 ' || r.phone_no,
  case when r.is_business then null else r.dob end,
  st.name || ' ' || r.house_no,
  pl.postal_code,
  pl.city,
  case when r.is_business then 'business' else 'private' end,
  t.id,
  r.created_at
from r
join seed_first_names fn on fn.id = r.fn_id
join seed_last_names  ln on ln.id = r.ln_id
join seed_streets     st on st.id = r.st_id
join seed_places      pl on pl.id = r.pl_id
join seed_trades      tr on tr.id = r.tr_id
join teams t on t.name = case when r.is_business then 'Erhverv'
                              when pl.region = 'east' then 'Kundeservice Øst'
                              else 'Kundeservice Vest' end
order by r.g;

-- Subscriptions: 1-3 per customer, about 20% cancelled, about 15% with a 10% discount ---

create temp table seed_segment_products as
select segment,
       row_number() over (partition by segment order by id) as idx,
       count(*)     over (partition by segment)              as n,
       id as product_id,
       monthly_price
from products;

with c as (
  select id, segment, created_at::date as since, 1 + floor(random() * 3)::int as n
  from customers
  order by id
),
r as (
  select c.id as customer_id, c.segment, c.since, s.k,
         random() as r_product, random() as r_start, random() as r_cancel,
         random() as r_cancel_at, random() as r_discount
  from c
  cross join lateral generate_series(1, c.n) as s(k)
  order by c.id, s.k
),
picked as (
  select r.*, sp.product_id, sp.monthly_price as list_price,
         r.since + floor(r.r_start * (date '2026-11-01' - r.since))::int as started_on
  from r
  join seed_segment_products sp
    on sp.segment = r.segment and sp.idx = 1 + floor(r.r_product * sp.n)::int
)
insert into subscriptions (customer_id, product_id, status, monthly_price, started_on, cancelled_on)
select customer_id,
       product_id,
       case when r_cancel < 0.2 then 'cancelled' else 'active' end,
       case when r_discount < 0.15 then round(list_price * 0.9, 2) else list_price end,
       started_on,
       case when r_cancel < 0.2
            then started_on + floor(r_cancel_at * (date '2026-11-25' - started_on))::int end
from picked
order by customer_id, k;

-- Invoices: Dec 2025 - Nov 2026, one per customer per month with active subscriptions ----

with monthly as (
  select s.customer_id, m.period_start, sum(s.monthly_price) as amount
  from (select generate_series(date '2025-12-01', date '2026-11-01', interval '1 month')::date
          as period_start) m
  join subscriptions s
    on s.started_on < (m.period_start + interval '1 month')::date
   and (s.cancelled_on is null or s.cancelled_on >= m.period_start)
  group by s.customer_id, m.period_start
),
r as (
  select monthly.*, random() as r_paid, random() as r_delay
  from monthly
  order by customer_id, period_start
)
insert into invoices (customer_id, period_start, amount, due_on, paid_on)
select customer_id,
       period_start,
       amount,
       period_start + 14,
       case when r_paid < 0.96
            then least(period_start + 4 + floor(r_delay * 25)::int, date '2026-11-25') end
from r
order by customer_id, period_start;

-- Cases: 3000, assigned to an agent in the customer's team ------------------------------
-- Closed cases are spread from mid-2025; open and waiting cases are from the last 30 days.

create temp table seed_team_agents as
select team_id,
       row_number() over (partition by team_id order by id) as idx,
       count(*)     over (partition by team_id)              as n,
       id as employee_id
from employees
where role = 'agent';

with r as (
  select g,
    1 + floor(random() * (select count(*) from customers))::int           as customer_id,
    1 + floor(random() * (select count(*) from seed_case_templates))::int as template_id,
    random() as r_agent, random() as r_status, random() as r_unassigned,
    random() as r_priority, random() as r_created, random() as r_duration
  from generate_series(1, 3000) as g
),
x as (
  select r.*, c.team_id,
         greatest(c.created_at, timestamptz '2025-06-01 09:00+02') as window_start,
         case when r.r_status < 0.7 then 'closed'
              when r.r_status < 0.8 then 'waiting'
              else 'open' end as status
  from r
  join customers c on c.id = r.customer_id
),
d as (
  select x.*,
         case when x.status = 'closed'
              then x.window_start + x.r_created * (timestamptz '2026-11-25 16:00+01' - x.window_start)
              else greatest(x.window_start,
                            timestamptz '2026-11-25 16:00+01' - x.r_created * interval '30 days') end
           as created_at
  from x
)
insert into cases (customer_id, assigned_to, category, priority, status, subject, description,
                   created_at, closed_at)
select d.customer_id,
       case when d.status = 'open' and d.r_unassigned < 0.3 then null else a.employee_id end,
       t.category,
       case when d.r_priority < 0.25 then 'low'
            when d.r_priority < 0.85 then 'normal'
            else 'high' end,
       d.status,
       t.subject,
       t.description,
       d.created_at,
       case when d.status = 'closed'
            then least(d.created_at + d.r_duration * interval '10 days',
                       timestamptz '2026-11-25 16:00+01') end
from d
join seed_case_templates t on t.id = d.template_id
join seed_team_agents a on a.team_id = d.team_id and a.idx = 1 + floor(d.r_agent * a.n)::int
order by d.g;

analyze;
