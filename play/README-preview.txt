MBG Puzzles - web preview (published at https://mbggames.com/puzzles/play/)

The same game as the app (version 1.13.1, free edition), with these limits:
- the puzzles of the day (number and word, every language): free, as in the app
- one free normal game of Codebreaker and one of Word Puzzle every 24 hours
- playing with a person (live match, friend challenge) and racing the computer: as in the app, they do
  not use up the free game; a live match can pair a player on the web with a player in the app
- the world top 20 and the MBG account work as in the app (api.mbggames.com) - the privacy
  policy promises that an account can also be deleted in the web version
- nothing to buy; a "Web preview" strip on every screen

Switches: js/app/edition.js, MBG.PREVIEW
  playStatus: 'soon' -> "Join the test": the player sends their Gmail address (WhatsApp / e-mail),
                        then registers as a tester at optInUrl
              'live' -> "Get it on Google Play" (playUrl)
  testUrl:    a test link that works for everyone (an open test) - then "Join the test" opens it directly
  optInUrl:   Google Play's opt-in page of the closed test (only works for testers you have added)
Texts of the preview in all eleven languages: js/app/preview.js
Turn the whole preview off: site.json -> "webPreview": false

Updating to a new app version: replace everything here with the app's www folder, then put back
css/preview.css, js/app/preview.js, the MBG.PREVIEW block in js/app/edition.js and the small
hooks (search the old files for "preview": two in js/app/app.js, one in js/app/access.js, two in
js/app/home.js), plus the two lines in index.html, word.html, codebreaker.html and match.html
(preview.css, preview.js). Also copy the app's privacy.html to the top of the repository.
