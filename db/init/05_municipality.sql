-- Second dataset, in its own database: a fictional municipality. See db/municipality.
create database municipality;
\connect municipality
\i /db/municipality/01_schema.sql
\i /db/municipality/02_security.sql
\i /db/municipality/03_cases.sql
