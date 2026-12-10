# Danske mailskabeloner til Hyldest (Supabase Auth)

Indsæt under Supabase → Authentication → Emails → Templates. Emne i feltet "Subject", HTML-filens indhold i "Message body".

| Supabase-skabelon | Fil | Emne |
|---|---|---|
| Invite user | `invitation.html` | Du er inviteret til Hyldest 📚 |
| Reset password | `glemt-adgangskode.html` | Ny adgangskode til Hyldest |
| Magic link | `login-link.html` | Dit login-link til Hyldest |
| Confirm signup | `bekraeft-email.html` | Bekræft din e-mail til Hyldest |
| Change email address | `skift-email.html` | Bekræft din nye e-mail i Hyldest |

"Magic link" bruges, når admin trykker "Send igen" til en, der endnu ikke har logget ind.
Variablerne i {{ }} udfyldes af Supabase – lad dem stå.
