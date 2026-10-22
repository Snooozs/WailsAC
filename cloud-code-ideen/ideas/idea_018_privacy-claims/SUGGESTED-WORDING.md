# Suggested wording for the gaps

For the owner to take, change or leave. **Not legal advice**, and not a statement of what the law requires: it is the plain
description of what the source code does, written as sentences that could stand in `Panel/apps/web/lib/privacy-content.ts`.
Nothing here has been put into the Panel. Where a sentence depends on data or on a decision that only the owner can check, it
says so. When a sentence like these is added, `bin/privacy-claims.mjs` reports the gap as closed and asks for the ledger to be
updated (`src/ledger.ts`: the fingerprint of the edited sentence and the new answer of the check).

Order of release matters here exactly as it does for the rest of the project: these sentences describe the code **as it is
deployed**. Add a sentence for a feature only when the feature is live (the live player screenshots, for example, are
deliberately left out until their release; see AGENTS.md).

## F-032 — hosts the policy does not name

Section 2 (after the sentence about Discord's image servers):

> The Models page loads vehicle, ped and weapon pictures directly from docs.fivem.net (Cfx.re). The Globe page loads its map
> style and tiles from CARTO (basemaps.cartocdn.com) and its imagery from NASA GIBS (gibs.earthdata.nasa.gov). When you open
> these pages your browser contacts those servers directly, and they see your IP address.

Section 7 (recipients):

> CARTO, NASA and Cfx.re: map and picture requests from your browser, on the Globe and Models pages.
> Valve (Steam): the Steam ID of a joining player, when the server uses the Steam ban check.

(The second sentence only becomes true when `STEAM_API_KEY` reaches the ingress container, which the compose file does not do today, F-037.)

Open for the owner: whether the CARTO style and tiles may be used this way commercially (AGENTS.md lists this as unchecked).

## F-033 — Discord tokens

Section 3 (after the list of stored profile fields):

> We also keep the access and refresh tokens that Discord issues when you log in. They are used to add you to the Wails Discord
> server and to refresh your avatar.

Open for the owner: whether the tokens should be stored encrypted (the sign-in library has an option for it that `auth.ts`
does not set), and whether the refresh token is needed after the one-time join.

## F-034 — passwords

Not a sentence to add before looking: `Account.password` and `User.legacyKeyLookupHash` can only be judged against the
database. If rows exist, the sentence "We have no passwords." should say that accounts from before the Discord-only sign-in
can still have a password hash. If none exist, removing the column and the verify hook would remove the gap in the code, and
the check would then answer "holds". (A migration for that is additive-only territory under rule 4 and is not proposed here.)

## F-035 — how long the map position is stored

Section 5, replacing "…are kept, while the player is online and for 15 minutes after joining":

> The map shows a player while they are online and for 15 minutes after joining. The country and the blurred position stay
> in a temporary cache for up to 24 hours and are then removed. The result of the VPN check is cached for six hours under a
> one-way hash of the IP address, so the same address is not sent to the service again within that time.

## F-036 — what stays

Section 8:

> A lifted ban stays in the database as a revoked record, with the identifiers it covered, until the server's license is
> deleted. Its evidence clip and screenshot are deleted when the ban is lifted.
> When an account is deleted, names and Discord IDs that a server owner saved as members of a server, the Discord ID of a
> trial-code request, and copies of earlier support tickets that were kept when a ticket was deleted stay, because they are no longer linked to the account.
> Support tickets and chat messages from the former panel support system are kept until they are deleted by hand.

Open for the owner: whether the old `Ticket`, `TicketMessage`, `TicketTranscript` and `ChatMessage` tables hold rows at all (not
looked at; nothing here reads data), and whether a deletion job for them is wanted. Any such job is a data deletion in
production and needs the owner's explicit go (rule 4).
