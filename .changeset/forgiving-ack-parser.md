---
"@celilo/cli": patch
---

Accept an acknowledgement the way people actually type it.

The reply grammar accepted `<token> ack` but not `ack <token>`, so an operator
who read "reply BPRJEH" and typed the natural "ack BPRJEH" had the verb parsed
as the token, failed a length check, and went unacknowledged. Verified live: two
real replies arrived and were both rejected as `unrecognised`.

The ack verb may now lead, trail, or be absent; case never matters; and the
token may be shortened to any prefix that is unambiguous among the deliveries
live at that moment, so `ack bp` works when one alert is outstanding. An
ambiguous prefix is refused as ambiguous rather than guessed at, and the sender
check is unchanged.
