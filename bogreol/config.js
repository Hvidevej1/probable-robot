// Ex Libris – forbindelse til databasen (Supabase).
// Står felterne tomme (eller åbnes appen med ?demo i adressen), kører appen i DEMO: alt gemmes kun i browseren.
// Nøglen her er Supabases offentlige "anon/publishable" nøgle og må gerne stå her – databasens adgangsregler
// sørger for, at hver bruger kun ser sine egne bøger. Læg ALDRIG "service_role"/"secret"-nøglen her.
window.EXLIBRIS_CONFIG = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  // Valgfri: API-nøgle til Google Books (kun hvis bogopslag begynder at fejle). Begræns den til exlibris.hrc-fotos.dk.
  googleBooksKey: '',
};
