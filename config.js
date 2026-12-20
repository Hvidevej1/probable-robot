// Fælles liste via tjenesten på samme adresse.
// Browseren får ingen databasenøgle. Tomme Supabase-felter betyder, at supabase-js ikke bruges.
window.MEDICIN_CONFIG = {
  service: true,
  supabaseUrl: '',
  supabaseAnonKey: '',
  // Offentlig nøgle til push-beskeder (VAPID). Den private del ligger kun i tjenestens miljø.
  vapidPublicKey: 'BM1jhS2YWMTuLKzxt6UrEf86gayIhmeKx6FgdOJyL2ZQHyrewiIBmadjpm0ilSmkYTNf8QvjLE29Lw2T3JrIzb4',
};
