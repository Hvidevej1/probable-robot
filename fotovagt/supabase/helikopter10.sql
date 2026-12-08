-- Fotovagt 15.74: Skive-basen ligger på Skive HEMS Heliport (EKSK), Folmentoftvej, Lundbro – ikke i Skive Lufthavn.
-- OurAirports: EKSK 56.557277, 8.975841 (ca. 12 km vest for lufthavnen EKSV). Bekræftet af DOC04's landing
-- 8/12 kl. 12.37 (56.5563, 8.9769). helikopter4.sql og den første helikopter7.sql havde lufthavnen (56.5502, 9.1730).
-- Kan køres flere gange.
update heli_baser set lat = 56.5573, lon = 8.9758, adresse = 'Folmentoftvej, Lundbro, 7800 Skive', kilde = 'ourairports EKSK'
 where navn = 'Base Skive';
