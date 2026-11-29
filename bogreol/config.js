// Hyldest – forbindelse til databasen (Supabase).
// Står felterne tomme (eller åbnes appen med ?demo i adressen), kører appen i DEMO: alt gemmes kun i browseren.
// Nøglen her er Supabases offentlige "anon/publishable" nøgle og må gerne stå her – databasens adgangsregler
// sørger for, at hver bruger kun ser sine egne bøger. Læg ALDRIG "service_role"/"secret"-nøglen her.
window.HYLDEST_CONFIG = {
  supabaseUrl: 'https://ebpdaxkrquuffagmjgqt.supabase.co',
  supabaseAnonKey: 'sb_publishable_YqZCBxmpYJYHonw2up5Cig_jtdiaWpw',
  // Valgfri: API-nøgle til Google Books (kun hvis bogopslag begynder at fejle). Begræns den til hyldest.hrc-fotos.dk.
  googleBooksKey: '',
};
