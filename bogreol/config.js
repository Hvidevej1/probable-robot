// Hyldest – forbindelse til databasen.
// service: true = egen tjeneste på samme adresse (ingen Supabase i browseren).
// Står felterne tomme og service er false (eller ?demo i adressen), kører appen i DEMO.
window.HYLDEST_CONFIG = {
  service: true,
  supabaseUrl: '',
  supabaseAnonKey: '',
};
