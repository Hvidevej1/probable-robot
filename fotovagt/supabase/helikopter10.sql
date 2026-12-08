-- Fotovagt 15.74: HEMS-base Skive flyttet fra Skive Lufthavn til den rigtige landingsplads ved Hem/Lundbro.
-- Placeringen er fundet ud fra DOC04's (LN-OUN, 47bdea) ADS-B-spor 3., 6. og 8. dec. 2026:
-- alle starter og landinger ender ved Folmentoftvej, ca. 56.557 / 8.975.
update heli_baser set lat = 56.5570, lon = 8.9750, adresse = 'Folmentoftvej, Lundbro, 7800 Skive', kilde = 'adsb-spor'
 where navn = 'Base Skive';

-- Landinger ved den rigtige base, som blev regnet som felt-landing, rettes til base.
update heli_begivenheder b set sted_type = 'base'
 where b.type = 'landet' and b.sted_type = 'felt' and b.kaldesignal = 'DOC04'
   and heli_afstand(b.lat, b.lon, 56.5570, 8.9750) <= 2;
