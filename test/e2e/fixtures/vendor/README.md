# Stand-ins for the captcha vendors' scripts

Written for these tests, from the vendors' public documentation of their
JavaScript APIs. They are not the vendors' code and solve nothing. Each one does
just enough to behave like the real loader from a page's point of view: it defines
the API object (`grecaptcha`, `hcaptcha`, `turnstile`), renders a widget (a frame
with a realistic address and the hidden response field), renders declarative
widgets by itself, and calls `onload`.

The tests serve them in place of the real addresses
(`https://www.google.com/recaptcha/api.js` and so on), so the extension sees the
script and frame addresses a real page has. Nothing in the tests reaches the internet.

A "vendor token" (`vendor-...`) is what the stand-in itself returns, as if a person
had passed the check. A test that sees one knows the extension did not step in.
