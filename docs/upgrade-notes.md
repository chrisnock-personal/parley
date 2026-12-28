# Upgrade notes

## Directory passwords shorter than 8 characters (#72)

The minimum directory password length is now 8 characters (`DIRECTORY_PASSWORD_MIN_LENGTH` in `controller/backend/src/services/directoryPassword.ts`). The check runs when a directory user is created or its password is reset.

- Existing users with a password of 1 to 7 characters keep it. Nothing is changed or locked on upgrade.
- Those passwords are also the SIP digest secret and the browser login, so they are the easiest to guess.
- Passwords are stored as bcrypt hashes, so the length cannot be checked afterwards. To be sure, reset every directory user's password in the console to one of at least 8 characters.
