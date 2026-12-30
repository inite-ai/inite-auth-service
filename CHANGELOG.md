# Changelog

All notable changes to this project are documented here. Format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [SemVer](https://semver.org/).

## [2.0.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.13.0...inite-auth-service-v2.0.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* **auth:** an access token issued to a client is no longer accepted at Auth's own endpoints; GET /v1/oauth/session, /embed/login and mountEmbed are removed; a client_credentials token with scope admin no longer opens the admin API.

### Features

* **admin:** suspending a client revokes its agents and signals each person cut off ([#427](https://github.com/inite-ai/inite-auth-service/issues/427)) ([b58f297](https://github.com/inite-ai/inite-auth-service/commit/b58f297da3a9f03066a45ee0242b9c9659d28d21))
* **admin:** the superadmin role can be granted, seen and not lost ([#327](https://github.com/inite-ai/inite-auth-service/issues/327)) ([657fb05](https://github.com/inite-ai/inite-auth-service/commit/657fb0515e42df4b3d7e161364b554c2fa48b909))
* **api:** errors outside the OAuth tree are RFC 9457 problem documents with a closed code catalogue ([#397](https://github.com/inite-ai/inite-auth-service/issues/397)) ([aa4acec](https://github.com/inite-ai/inite-auth-service/commit/aa4acecbde5e561efd9d457f0f5936a00bdef5df))
* **app-orgs:** auth decides who may change whom (Inite-Actor), owner transfer ([#353](https://github.com/inite-ai/inite-auth-service/issues/353)) ([0c7c725](https://github.com/inite-ai/inite-auth-service/commit/0c7c72570d77e70c405bddf2a5c057af4fba9733))
* **app-orgs:** products keep their tenants' teams and invites in INITE ID ([#350](https://github.com/inite-ai/inite-auth-service/issues/350)) ([#351](https://github.com/inite-ai/inite-auth-service/issues/351)) ([26c1b35](https://github.com/inite-ai/inite-auth-service/commit/26c1b35d274159111d4a76c4056a140ce898d3bb))
* **auth:** a disabled account state, a self-profile allow-list, hashed mailed tokens ([#370](https://github.com/inite-ai/inite-auth-service/issues/370)) ([79f5705](https://github.com/inite-ai/inite-auth-service/commit/79f5705b2932e2a975e3ab0eb15703ce1e285e97))
* **auth:** an account with two-factor on passes a second step at sign-in ([#448](https://github.com/inite-ai/inite-auth-service/issues/448)) ([12d0bf5](https://github.com/inite-ai/inite-auth-service/commit/12d0bf5ee78c20e89d6128d939254607a41445f7))
* **auth:** first proof of an address, POST sign-in links, tenant-scoped SAML ([#372](https://github.com/inite-ai/inite-auth-service/issues/372)) ([410853b](https://github.com/inite-ai/inite-auth-service/commit/410853b939f70be04f95e3de6484c4fb5d82fcd2))
* **auth:** limit registration and password sign-in per network ([be5243a](https://github.com/inite-ai/inite-auth-service/commit/be5243a79f063cb09bb99c044b92f61933c9777d))
* **auth:** refuse sign-up on disposable e-mail domains ([3f212ae](https://github.com/inite-ai/inite-auth-service/commit/3f212aefb86452dd50883ace74c932f1aa035871))
* **clients:** content-generator-billing, the content generator's machine client for billing's service API ([#340](https://github.com/inite-ai/inite-auth-service/issues/340)) ([dbf69f0](https://github.com/inite-ai/inite-auth-service/commit/dbf69f0f19d087c2546f79aa4a0888e7492aeda3))
* **clients:** demo persona lists for inite.travel, inite.food and inite.health ([#435](https://github.com/inite-ai/inite-auth-service/issues/435)) ([97b1d0b](https://github.com/inite-ai/inite-auth-service/commit/97b1d0bf8badbd1423a137d1eda938bebeb38b14))
* **clients:** inite-education keeps its centres' teams in INITE ID (orgsPrefix edu-, [#350](https://github.com/inite-ai/inite-auth-service/issues/350)) ([#352](https://github.com/inite-ai/inite-auth-service/issues/352)) ([6e45e7e](https://github.com/inite-ai/inite-auth-service/commit/6e45e7e579cfc1eea488143186d9dea13d73f037))
* **clients:** initeai-brain machine client for inite.ai's Brain feed ([#338](https://github.com/inite-ai/inite-auth-service/issues/338)) ([73b1620](https://github.com/inite-ai/inite-auth-service/commit/73b16209c1b3114ccaeaf6bb81801118454eff5c))
* **clients:** isolate six product Brain machine clients ([#472](https://github.com/inite-ai/inite-auth-service/issues/472)) ([6059fc8](https://github.com/inite-ai/inite-auth-service/commit/6059fc87ccd8e10d1ecefe0afed1e6cdcdae42e2))
* **clients:** register Floripa Concierge for service checkout ([#476](https://github.com/inite-ai/inite-auth-service/issues/476)) ([6d8dcb5](https://github.com/inite-ai/inite-auth-service/commit/6d8dcb5d2d4e5732d5c8f621cdbbd6984ce85006))
* **email:** an account keeps its language, and every mail is written in it ([#467](https://github.com/inite-ai/inite-auth-service/issues/467)) ([3ccf389](https://github.com/inite-ai/inite-auth-service/commit/3ccf389decaf24711b4512ffae2ed8ceafbb3a50))
* **frontend:** the admin console page asks the access policy on the server ([#432](https://github.com/inite-ai/inite-auth-service/issues/432)) ([dffbfb1](https://github.com/inite-ai/inite-auth-service/commit/dffbfb161679882da283b227ecea4634922a1c48))
* **oauth:** a later request for more scopes asks only about the new ones ([#382](https://github.com/inite-ai/inite-auth-service/issues/382)) ([e4b0ceb](https://github.com/inite-ai/inite-auth-service/commit/e4b0ceb4af57bb66fe083672afc9f5f36855cdec))
* **oauth:** a product declares its demo personas in its client manifest ([#433](https://github.com/inite-ai/inite-auth-service/issues/433)) ([ab1f429](https://github.com/inite-ai/inite-auth-service/commit/ab1f4296346c1af203b893781452a55a64c1e8a3))
* **oauth:** a refused authorization_code, refresh_token or device_code grant writes a security event ([#449](https://github.com/inite-ai/inite-auth-service/issues/449)) ([90687ec](https://github.com/inite-ai/inite-auth-service/commit/90687ec02a991d8516577404f5c20974cc32900c))
* **oauth:** a revocation feed ends a disabled account's tokens at the resource servers in seconds ([#434](https://github.com/inite-ai/inite-auth-service/issues/434)) ([482613d](https://github.com/inite-ai/inite-auth-service/commit/482613d476cc3799c9afddc39976d3ca2a779560))
* **oauth:** an authorization request that cannot redirect shows a page to a browser ([#461](https://github.com/inite-ai/inite-auth-service/issues/461)) ([9768cff](https://github.com/inite-ai/inite-auth-service/commit/9768cff19af5616b60296dd8221454e48ea185fc))
* **oauth:** client ID metadata documents get a switch, a host deny-list and the open-registration rules ([#381](https://github.com/inite-ai/inite-auth-service/issues/381)) ([1a03425](https://github.com/inite-ai/inite-auth-service/commit/1a034256cba4d03c4a7e3614237df164ba723fe3))
* **oauth:** client metadata documents are read from listed hosts only by default ([#436](https://github.com/inite-ai/inite-auth-service/issues/436)) ([db8d0ec](https://github.com/inite-ai/inite-auth-service/commit/db8d0ec7608a00edeae4f612520b736e8780bd8e))
* **oauth:** DPoP binds the tokens of every grant, and a public client's refresh tokens ([#380](https://github.com/inite-ai/inite-auth-service/issues/380)) ([9fc7d53](https://github.com/inite-ai/inite-auth-service/commit/9fc7d53997e050da8034972f5949f8f2a9cc23e1))
* **oauth:** honour max_age and prompt=login at authorization, and state auth_time in ID tokens ([#452](https://github.com/inite-ai/inite-auth-service/issues/452)) ([bd65975](https://github.com/inite-ai/inite-auth-service/commit/bd6597545283c9a17a09a81db39e40e866ce2479))
* **oauth:** introspection answers by the kind of token and by who asks ([#421](https://github.com/inite-ai/inite-auth-service/issues/421)) ([b2e6f50](https://github.com/inite-ai/inite-auth-service/commit/b2e6f50e1872b0257ef58bf4e76f708f70194630))
* **oauth:** no tokens for a password account until its e-mail is verified ([#362](https://github.com/inite-ai/inite-auth-service/issues/362)) ([e7f5ec5](https://github.com/inite-ai/inite-auth-service/commit/e7f5ec5e2f411cfdcc73cd899c5e0a0e3742c515)), closes [#361](https://github.com/inite-ai/inite-auth-service/issues/361)
* **oauth:** operator power needs a recent passkey sign-in ([#364](https://github.com/inite-ai/inite-auth-service/issues/364)) ([a6f1b1f](https://github.com/inite-ai/inite-auth-service/commit/a6f1b1f6f2ae25f814d2255998d48495945034b6)), closes [#363](https://github.com/inite-ai/inite-auth-service/issues/363)
* **oauth:** point an agent's DID document to its payment addresses ([#345](https://github.com/inite-ai/inite-auth-service/issues/345)) ([5b594e7](https://github.com/inite-ai/inite-auth-service/commit/5b594e7eba826c6433fa48bcc7bf521ec6d83379))
* **scopes:** brain:retention and brain:forget; break3-brain sets its retention, inite-operator-brain for operator erasures ([#347](https://github.com/inite-ai/inite-auth-service/issues/347)) ([e325cc1](https://github.com/inite-ai/inite-auth-service/commit/e325cc19b517e7e22b9cfee8efdab6787bc85d25))
* **security-events:** a change is written in one transaction with its security event ([#425](https://github.com/inite-ai/inite-auth-service/issues/425)) ([d67b470](https://github.com/inite-ai/inite-auth-service/commit/d67b4704293f31ef26f75f045fc35eb6d7f71aa0))
* **security-events:** an alert about a new account nobody vouches for suspends it ([#429](https://github.com/inite-ai/inite-auth-service/issues/429)) ([209ae14](https://github.com/inite-ai/inite-auth-service/commit/209ae143751aab8a157529d7a8a1e24b98ecc93b))
* **security-events:** burst questions for operators, and alerts raised from them ([#415](https://github.com/inite-ai/inite-auth-service/issues/415)) ([49c9367](https://github.com/inite-ai/inite-auth-service/commit/49c9367aac610d0a518c291911b833d11b461a43))
* **security-events:** changes to clients, privileges, memberships and accounts have their own events ([#428](https://github.com/inite-ai/inite-auth-service/issues/428)) ([27ed45b](https://github.com/inite-ai/inite-auth-service/commit/27ed45b8b99525210eab966178f9e1630dfbb21d))
* **security-events:** every attempt on a credential is recorded with its target, door and a closed reason ([#405](https://github.com/inite-ai/inite-auth-service/issues/405)) ([d199ef1](https://github.com/inite-ai/inite-auth-service/commit/d199ef178f3ab3e2fccfc8465c6f4fe2d6939a6c))
* **security-events:** typed security events, stored, counted and readable by operators ([#386](https://github.com/inite-ai/inite-auth-service/issues/386)) ([af57246](https://github.com/inite-ai/inite-auth-service/commit/af572466721f6656665c44fd92d937f3a8751c34))
* **security:** rate-limit counters in Redis, a per-method hold for sign-in, and client suspension ([#387](https://github.com/inite-ai/inite-auth-service/issues/387)) ([477541e](https://github.com/inite-ai/inite-auth-service/commit/477541eb97ff920e9e2113ef0532d712cea84039))
* **service:** partner role door for product backends (roles:partner) ([#329](https://github.com/inite-ai/inite-auth-service/issues/329)) ([a3d3708](https://github.com/inite-ai/inite-auth-service/commit/a3d370818e9052ed3e256bae32519a63f36e9d2f))
* **signup:** a wallet-only account adds and verifies an e-mail address before it is issued tokens ([#406](https://github.com/inite-ai/inite-auth-service/issues/406)) ([a3b2b5f](https://github.com/inite-ai/inite-auth-service/commit/a3b2b5ffae84873b8d8c25c9bc56bc2c61ade364))
* **signup:** an optional Cloudflare Turnstile challenge on the hosted sign-up and sign-in forms ([#398](https://github.com/inite-ai/inite-auth-service/issues/398)) ([539f07a](https://github.com/inite-ai/inite-auth-service/commit/539f07a8e6ec062f2739a48cea2bc82224249f67))
* **telegram:** link Telegram to an existing account; inite.ai's and inite.digital's bots ([943eccc](https://github.com/inite-ai/inite-auth-service/commit/943eccc624d1aadf3ba9624b7d7911e497162cf0))
* **wallet:** contract wallets can sign in and be linked; the person picks the wallet ([#349](https://github.com/inite-ai/inite-auth-service/issues/349)) ([7299204](https://github.com/inite-ai/inite-auth-service/commit/72992040a0e61f7ea033cd26cd421947c21e6ab8))


### Bug Fixes

* /metrics takes a machine token, an undefined identifying filter is refused, every route declares its access ([#391](https://github.com/inite-ai/inite-auth-service/issues/391)) ([72b1169](https://github.com/inite-ai/inite-auth-service/commit/72b1169761497a56a3ea0360aad01711d48b77b5))
* **account:** the last way into an account is not removed by a wallet or Telegram unlink ([#442](https://github.com/inite-ai/inite-auth-service/issues/442)) ([280e2d0](https://github.com/inite-ai/inite-auth-service/commit/280e2d052884889ad6a65c096c3e67c30ed87a26))
* **account:** the wallet pages read a Billing error as an RFC 9457 problem document ([#409](https://github.com/inite-ai/inite-auth-service/issues/409)) ([6510be4](https://github.com/inite-ai/inite-auth-service/commit/6510be42229e473319dc0e308a5bdbfa96ad6aaf))
* **admin:** a failed action says why, and the console stays open when the API does not answer ([#459](https://github.com/inite-ai/inite-auth-service/issues/459)) ([42a3517](https://github.com/inite-ai/inite-auth-service/commit/42a35171c1d9d906a4fca9b915c8c97fd2f2b3f4))
* **api-keys:** a person's API keys are revoked when their membership of the organisation ends ([#465](https://github.com/inite-ai/inite-auth-service/issues/465)) ([bdf020c](https://github.com/inite-ai/inite-auth-service/commit/bdf020ca8780c02a6301f6da9a50b3a40591ff45))
* **auth:** a demo token is not a sign-in at Auth's own endpoints ([#360](https://github.com/inite-ai/inite-auth-service/issues/360)) ([6f0eb3b](https://github.com/inite-ai/inite-auth-service/commit/6f0eb3b4d392d83114cda3d87b1e423fb3b79bd6))
* **auth:** a link or code for an address that got an account meanwhile signs in to that account ([#444](https://github.com/inite-ai/inite-auth-service/issues/444)) ([e574e91](https://github.com/inite-ai/inite-auth-service/commit/e574e918ed3c27337853d6cc65a7193093a3c074))
* **auth:** a locked account and a taken address are answered as any other ([#453](https://github.com/inite-ai/inite-auth-service/issues/453)) ([747d15a](https://github.com/inite-ai/inite-auth-service/commit/747d15a9d9a2557b9b437696c4e4d0705dc258ac))
* **auth:** a password reset binds a regenerated session ([#422](https://github.com/inite-ai/inite-auth-service/issues/422)) ([4084756](https://github.com/inite-ai/inite-auth-service/commit/4084756085d550932bf3e304c542833b6b8eebab))
* **auth:** an e-mail address is one account in whatever case it is typed ([#454](https://github.com/inite-ai/inite-auth-service/issues/454)) ([034d6b9](https://github.com/inite-ai/inite-auth-service/commit/034d6b9f4195aa3d87af30b1a6f20ebb66040f3c))
* **auth:** Auth's own endpoints accept only tokens meant for Auth; machine operators are explicit ([#371](https://github.com/inite-ai/inite-auth-service/issues/371)) ([c1dae38](https://github.com/inite-ai/inite-auth-service/commit/c1dae383a85a3bd3b18fd2ba259d8a5b9e188a5e))
* **auth:** changes to credentials need a recent sign-in and this server's own token ([#389](https://github.com/inite-ai/inite-auth-service/issues/389)) ([d6f7e74](https://github.com/inite-ai/inite-auth-service/commit/d6f7e74ee36185703c0658665bfc207c78ef8165))
* **auth:** provider callbacks land on the login page's host; a refused Telegram widget sign-in shows the login page ([#445](https://github.com/inite-ai/inite-auth-service/issues/445)) ([6032dbb](https://github.com/inite-ai/inite-auth-service/commit/6032dbb54d6bc1777387185a2786962af0c3b7cd))
* **auth:** sign-up abuse hardening: disposable domains, per-network limits, per-person admin scopes ([6e6e2b9](https://github.com/inite-ai/inite-auth-service/commit/6e6e2b9961fe7f2b86511e6921bd4c3b3db6d053))
* **auth:** the addresses stored with capitals before the any-case rule are lower-cased ([#464](https://github.com/inite-ai/inite-auth-service/issues/464)) ([64760d2](https://github.com/inite-ai/inite-auth-service/commit/64760d2d9d298a2c12acd74b4ade60bbfc200eb4))
* **clients:** neuralcosmology returns to /callback, as its sign-in does ([#331](https://github.com/inite-ai/inite-auth-service/issues/331)) ([8d4bade](https://github.com/inite-ai/inite-auth-service/commit/8d4bade4b0e2d98d09926f8106ee8436729dfff4))
* **deploy:** a deploy swaps each container beside the old one, so no request meets a gap ([#395](https://github.com/inite-ai/inite-auth-service/issues/395)) ([cadc59c](https://github.com/inite-ai/inite-auth-service/commit/cadc59c7469121ee9c621c845cd1f2746b6b7e8b))
* **deploy:** read the end of the Traefik access log by bytes in the edge check ([#473](https://github.com/inite-ai/inite-auth-service/issues/473)) ([b29c301](https://github.com/inite-ai/inite-auth-service/commit/b29c301517e9189818a9f927083f6a71720d52a1))
* **deploy:** the swap waits long enough for a buffered Traefik access log ([#430](https://github.com/inite-ai/inite-auth-service/issues/430)) ([2bdb15f](https://github.com/inite-ai/inite-auth-service/commit/2bdb15f4ee6237c0452d54e6e535e181a6521868))
* **deps:** cross-spawn 7.0.x -&gt; 7.1.2 (GHSA-ghv9-86vm-4v8m) ([eae48ab](https://github.com/inite-ai/inite-auth-service/commit/eae48ab45a71215a7e6d2c5d2f06be738aa74c16))
* **deps:** cross-spawn 7.0.x -&gt; 7.1.2 (GHSA-ghv9-86vm-4v8m) ([331a1dc](https://github.com/inite-ai/inite-auth-service/commit/331a1dc56e189f43a862f2ebe08f1649c4072d4d))
* **email:** the footer carries the year the mail is sent in; every mail is rendered in a test ([#463](https://github.com/inite-ai/inite-auth-service/issues/463)) ([c0f0c16](https://github.com/inite-ai/inite-auth-service/commit/c0f0c16ef4ef53a6fb2ba2a90845941d120acc83))
* **frontend:** every refusal is a sentence in the language of the page ([#456](https://github.com/inite-ai/inite-auth-service/issues/456)) ([62bea65](https://github.com/inite-ai/inite-auth-service/commit/62bea65c517ef5dffcf550c33c4c2a720563f880))
* **frontend:** sign-in screens say what went wrong, offer a resend and return to where the person was ([#457](https://github.com/inite-ai/inite-auth-service/issues/457)) ([99e64e6](https://github.com/inite-ai/inite-auth-service/commit/99e64e6908364e1d9ec3c10aa83ba40c3268c083))
* **frontend:** the device page is readable in the light theme; account and error pages speak the page's language ([#458](https://github.com/inite-ai/inite-auth-service/issues/458)) ([760bf5b](https://github.com/inite-ai/inite-auth-service/commit/760bf5b57d653440c3cebc7633a2017122a0dd4a))
* **frontend:** the TON Connect SDK loads only when a person opens the TON option ([#462](https://github.com/inite-ai/inite-auth-service/issues/462)) ([f0f2365](https://github.com/inite-ai/inite-auth-service/commit/f0f236579ba44ba3bfaa7e5637c634045583fa18))
* **frontend:** use compact verification on narrow sign-in and registration forms ([#477](https://github.com/inite-ai/inite-auth-service/issues/477)) ([d4adb89](https://github.com/inite-ai/inite-auth-service/commit/d4adb89900140de7b6641be5123f155c81125ba4))
* **health:** /ready answers 503 while stopping and checks settings and the signing key ([#402](https://github.com/inite-ai/inite-auth-service/issues/402)) ([7dafd8c](https://github.com/inite-ai/inite-auth-service/commit/7dafd8ca9116e4cde90d6bd11f51ff948668eddb))
* **identity:** an e-mail change completes only in the account's own signed-in session ([#451](https://github.com/inite-ai/inite-auth-service/issues/451)) ([86f3f5c](https://github.com/inite-ai/inite-auth-service/commit/86f3f5cc99855711e3355b22f02380f24fee7adc))
* **identity:** link an EVM wallet only with a message issued for that account ([#348](https://github.com/inite-ai/inite-auth-service/issues/348)) ([676fc1a](https://github.com/inite-ai/inite-auth-service/commit/676fc1a19a899605124953e4255a1e5e0f85f5b9))
* **logging:** an identifier in a log line is hashed under a key, the one security events use ([#417](https://github.com/inite-ai/inite-auth-service/issues/417)) ([becb730](https://github.com/inite-ai/inite-auth-service/commit/becb7304dca84398f9d3fae3aa627ce00e087ec7))
* **mail:** one mail per unproven address, a budget for such mail across every door ([#390](https://github.com/inite-ai/inite-auth-service/issues/390)) ([c7bc31c](https://github.com/inite-ai/inite-auth-service/commit/c7bc31ccc3cf73dc2f24e979b89ced8e9b94482e))
* **mail:** verification on a click, credentials set before proof do not survive it, and "this wasn't me" ([#392](https://github.com/inite-ai/inite-auth-service/issues/392)) ([d975966](https://github.com/inite-ai/inite-auth-service/commit/d975966ea5bc7c2a7bbc4686ed08a989e2c12c0e))
* **oauth:** /authorize no longer stores a session for a caller who is not signed in ([#403](https://github.com/inite-ai/inite-auth-service/issues/403)) ([1172009](https://github.com/inite-ai/inite-auth-service/commit/11720091ee00fd1a4ec142e56f9ddfe58b3d80a3))
* **oauth:** a client metadata document that cannot be reached is tried once more, and the one accepted last stands in ([#474](https://github.com/inite-ai/inite-auth-service/issues/474)) ([bbda19a](https://github.com/inite-ai/inite-auth-service/commit/bbda19a3e40a2f6ba527470c54f32a3249358e4f))
* **oauth:** a device code is approved, denied and redeemed with conditional writes; user grants name the authenticated client ([#443](https://github.com/inite-ai/inite-auth-service/issues/443)) ([0b7e1b7](https://github.com/inite-ai/inite-auth-service/commit/0b7e1b7628f73cd4c2d876a3c822de2ec7918be2))
* **oauth:** a device is approved on a ticket from the browser session; the pre-ticket consent routes are removed ([#388](https://github.com/inite-ai/inite-auth-service/issues/388)) ([ebcaa43](https://github.com/inite-ai/inite-auth-service/commit/ebcaa43c0f1488e43529a1408cd460833b3ebb2c))
* **oauth:** a personal workspace goes to an account with a verified e-mail ([#373](https://github.com/inite-ai/inite-auth-service/issues/373)) ([ffa0560](https://github.com/inite-ai/inite-auth-service/commit/ffa0560e10c9008c23c74bf8358b58c134eabdc2))
* **oauth:** a token names an organisation the person works in; reserved role names; a direct add waits for the person ([#384](https://github.com/inite-ai/inite-auth-service/issues/384)) ([c370de2](https://github.com/inite-ai/inite-auth-service/commit/c370de273a15e1649ad719362c18129eac9f645a))
* **oauth:** an organisation role is never a platform role ([1ac7afa](https://github.com/inite-ai/inite-auth-service/commit/1ac7afada3b122dd145bc09c4998968c24004c98))
* **oauth:** an organisation role is never a platform role ([68b030a](https://github.com/inite-ai/inite-auth-service/commit/68b030a9658c3684b4cbd5e386cb44e2fadfdb3e))
* **oauth:** client metadata documents follow the draft on client authentication and display ([#438](https://github.com/inite-ai/inite-auth-service/issues/438)) ([aa945f7](https://github.com/inite-ai/inite-auth-service/commit/aa945f7c1026729d80b5bb9ac104bd3e1a9bf875))
* **oauth:** issue admin-level scopes per person, not per client ([eef0151](https://github.com/inite-ai/inite-auth-service/commit/eef0151a25e604fbf5a88e837262e8a15e96c7c6))
* **oauth:** product scopes need an organisation; public clients ask; every sign-up door has a switch and a quota ([#377](https://github.com/inite-ai/inite-auth-service/issues/377)) ([5018938](https://github.com/inite-ai/inite-auth-service/commit/50189386a4ef0194a96f4f92a01eea77a0a81787))
* **oauth:** remember consent per resource; key auth at revocation and introspection ([#439](https://github.com/inite-ai/inite-auth-service/issues/439)) ([70c35aa](https://github.com/inite-ai/inite-auth-service/commit/70c35aa4378960c1d1507900bbe3cc4279d83228))
* **oauth:** return HTTP 200 for successful token responses ([#356](https://github.com/inite-ai/inite-auth-service/issues/356)) ([1874ec6](https://github.com/inite-ai/inite-auth-service/commit/1874ec6ac96d9a43971ca435cd96c583eecd6801))
* **oauth:** the server decides consent; client URIs, framing headers and device flow hardened ([#366](https://github.com/inite-ai/inite-auth-service/issues/366)) ([8f248c9](https://github.com/inite-ai/inite-auth-service/commit/8f248c9d8ccea7a07c3fa18c8b69368fe8167a27))
* **oauth:** token exchange, API keys, the demo rate bucket and a replayed code check what still stands ([#455](https://github.com/inite-ai/inite-auth-service/issues/455)) ([7a4f53a](https://github.com/inite-ai/inite-auth-service/commit/7a4f53a252d50da344365c900e95d244c8534588))
* **openapi:** the served OpenAPI document lists only public operations ([#471](https://github.com/inite-ai/inite-auth-service/issues/471)) ([3594571](https://github.com/inite-ai/inite-auth-service/commit/35945713b65409865cd510309c5c50b04f56867b))
* **passkey:** a WebAuthn answer is checked for its shape before it is typed ([#420](https://github.com/inite-ai/inite-auth-service/issues/420)) ([f234038](https://github.com/inite-ai/inite-auth-service/commit/f23403871347b55bf98e873098a165af0772ca78))
* **passkey:** refused ceremonies answer 4xx, sign-ins are recorded and rotate the session id, the pages say what happened ([#412](https://github.com/inite-ai/inite-auth-service/issues/412)) ([0cd7d81](https://github.com/inite-ai/inite-auth-service/commit/0cd7d81eb04efcafbfdfb74b1d9fa016c8b4dc2d))
* **password:** a password change ends other sessions, a reset link is taken once, wrong guesses are counted in the database ([#441](https://github.com/inite-ai/inite-auth-service/issues/441)) ([e7ad2ca](https://github.com/inite-ai/inite-auth-service/commit/e7ad2ca22e2b92e1114aa977d4ba273c91124a88))
* **password:** one password rule at sign-up, reset and change ([#460](https://github.com/inite-ai/inite-auth-service/issues/460)) ([79fb4a2](https://github.com/inite-ai/inite-auth-service/commit/79fb4a2d4a358d91a028701a7a70dece3749498f))
* **saml:** a response answers one request of this server, once, for an account the connection reaches ([#446](https://github.com/inite-ai/inite-auth-service/issues/446)) ([6000a3f](https://github.com/inite-ai/inite-auth-service/commit/6000a3fde8f67032910be6b05b31d864df8f6907))
* **signup:** a maintained disposable-mail list, and per-domain limits on new verified accounts ([#394](https://github.com/inite-ai/inite-auth-service/issues/394)) ([8d69874](https://github.com/inite-ai/inite-auth-service/commit/8d698747cbc3ba97de1c8bbe17b484d135c9c3d0))
* **signup:** the disposable-mail list is fetched and kept by the service, not a file in the repository ([#396](https://github.com/inite-ai/inite-auth-service/issues/396)) ([78816c1](https://github.com/inite-ai/inite-auth-service/commit/78816c19fe76b5195d465cf0e82274882bd0581f))
* **signup:** the disposable-mail rule holds on e-mail change, provider sign-up and proven contact ([#379](https://github.com/inite-ai/inite-auth-service/issues/379)) ([b614f25](https://github.com/inite-ai/inite-auth-service/commit/b614f251c3b8eb03b7b38b6751040d7ad5ef7a4e))
* **ssf:** a security event token names the active signing key by its configured kid ([#416](https://github.com/inite-ai/inite-auth-service/issues/416)) ([8a215f2](https://github.com/inite-ai/inite-auth-service/commit/8a215f2e88625a0ad18b5e5349a2e795ffe08b9c))
* **ssf:** an operator's disable and enable of an account are sent as security events ([#383](https://github.com/inite-ai/inite-auth-service/issues/383)) ([ae8f383](https://github.com/inite-ai/inite-auth-service/commit/ae8f3838b6ffbb72f907edf7a7d4eef106b77272))
* **telegram:** count import outcomes in a Map ([6ed9f4d](https://github.com/inite-ai/inite-auth-service/commit/6ed9f4db9661a24429a703ccef80a1e312e505c2))
* **telegram:** linking and unlinking ask for a recent sign-in; the unreachable import route is removed ([#447](https://github.com/inite-ai/inite-auth-service/issues/447)) ([8b669a3](https://github.com/inite-ai/inite-auth-service/commit/8b669a3c5e91829d344135296df4fd553722737b))
* **ui:** localize the Identity introduction and account actions ([#475](https://github.com/inite-ai/inite-auth-service/issues/475)) ([85ad493](https://github.com/inite-ai/inite-auth-service/commit/85ad4936ec7d4e0b063afb491320a04398f9de01))
* **wallet:** a contract's yes is one ABI word, and the text to sign names the page's host ([#440](https://github.com/inite-ai/inite-auth-service/issues/440)) ([4f4ed20](https://github.com/inite-ai/inite-auth-service/commit/4f4ed204ff508ccda20f658ddb21ce4879f602d7))
* **wallet:** the chain a wallet signs for and is stored with is the one the signature RPC reports ([#450](https://github.com/inite-ai/inite-auth-service/issues/450)) ([7cd79f3](https://github.com/inite-ai/inite-auth-service/commit/7cd79f303a11ea7dbbf039d9e66d61d2e3920c3e))

## [1.13.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.12.0...inite-auth-service-v1.13.0) (2026-11-19)


### Features

* **clients:** &lt;product&gt;-brain machine clients for twelve family products ([66f7d80](https://github.com/inite-ai/inite-auth-service/commit/66f7d80fdc06e1cc6199a8b02007fb2de1ea6675))
* **clients:** break3-brain, Break3's own machine client for INITE Brain ([b1b6a1f](https://github.com/inite-ai/inite-auth-service/commit/b1b6a1fb23ffa9b38ed76e0bd95f22567969db64))
* **clients:** break3-brain, Break3's own machine client for INITE Brain ([2e439c8](https://github.com/inite-ai/inite-auth-service/commit/2e439c86bccc6929adde51c483b9dfc725fc392d))
* **clients:** custody, the INITE Custody docs site ([bfb584e](https://github.com/inite-ai/inite-auth-service/commit/bfb584ef80247ca7bf1c4fccd72b5f903aaddf96))
* **clients:** custody, the INITE Custody docs site at custody.inite.ai ([f337d8c](https://github.com/inite-ai/inite-auth-service/commit/f337d8cbaa45bbb661af198d9183dd663eff25dc))
* **clients:** each family product's own machine client for INITE Brain ([2c80ed0](https://github.com/inite-ai/inite-auth-service/commit/2c80ed0d3fad2609286f452f638ed433a85378be))
* **clients:** estate-brain and digital-brain machine clients for INITE Brain ([2f1e9e9](https://github.com/inite-ai/inite-auth-service/commit/2f1e9e956c1ea820c4743d51377e8a01f59b5d29))
* **clients:** estate-brain and digital-brain, each product's own machine client for INITE Brain ([a4fc44c](https://github.com/inite-ai/inite-auth-service/commit/a4fc44c7442d78ffc1a8e7b434003748a1f1b5bd))
* **clients:** first-party OAuth clients as code, every URL derived from the origin ([7cae13f](https://github.com/inite-ai/inite-auth-service/commit/7cae13f06954d107f1cc871318d9c91e2bd8f532))
* **clients:** first-party OAuth clients as code, every URL derived from the origin ([b9c3f8c](https://github.com/inite-ai/inite-auth-service/commit/b9c3f8c27d0822bdd7dcaaa1affa081a9a5e7568))
* **clients:** machine and public manifests; bring break3-backend, inite-education-billing and floripa under clients/ ([#292](https://github.com/inite-ai/inite-auth-service/issues/292)) ([849585f](https://github.com/inite-ai/inite-auth-service/commit/849585f40dff98d549fd4f27c2e93b1c28e0eaf2))
* **clients:** smart-chat signs in on break3.app as well as break3.inite.health ([#285](https://github.com/inite-ai/inite-auth-service/issues/285)) ([dcf26d5](https://github.com/inite-ai/inite-auth-service/commit/dcf26d569c381c364829cd4cad96c6297c9fa00d))
* **clients:** studio-brain, INITE Studio's product tenant for INITE Brain ([23fc134](https://github.com/inite-ai/inite-auth-service/commit/23fc134a4db6f3a060a2f8f78c3bdda4e8a6120b))
* **customer-lane:** storefront orgs kept by their product ([#304](https://github.com/inite-ai/inite-auth-service/issues/304)) ([2e8bf01](https://github.com/inite-ai/inite-auth-service/commit/2e8bf01b37cb0b65af4181a85b8d58b0fe149364))
* **customer-lane:** storefront orgs kept by their product ([#304](https://github.com/inite-ai/inite-auth-service/issues/304)) ([93326ef](https://github.com/inite-ai/inite-auth-service/commit/93326ef193ad47cd759fee24f3788bcca72df55a))
* **deploy:** Telegram sign-in for floripa.info ([@floripa](https://github.com/floripa)_ru_bot) ([a4cfae1](https://github.com/inite-ai/inite-auth-service/commit/a4cfae1ef2c2fd8315d354324c7d0a4d230ff27c))
* **deploy:** Telegram sign-in for floripa.info via [@floripa](https://github.com/floripa)_ru_bot ([df37ad2](https://github.com/inite-ai/inite-auth-service/commit/df37ad2f87abd451771967772b18904542dea379))
* **deploy:** Telegram sign-in on prod, [@break3](https://github.com/break3)_bot for smart-chat ([edf4e7c](https://github.com/inite-ai/inite-auth-service/commit/edf4e7cbbd1656d1786b96e2af2eac70d0bbf6d7))
* **deploy:** Telegram sign-in on prod, [@break3](https://github.com/break3)_bot for smart-chat ([5a33aee](https://github.com/inite-ai/inite-auth-service/commit/5a33aee035394d24c2755a0b0437a5c5464d581c))
* invitee sign-in — login_hint, no dropped OAuth params, password reset that returns to the client ([#251](https://github.com/inite-ai/inite-auth-service/issues/251)) ([33bcf55](https://github.com/inite-ai/inite-auth-service/commit/33bcf55f67a064f7e03352d59538a84517755d50))
* **mtls:** INITE Client CA issuing, edge on the file provider, and a revocation deny-list ([#258](https://github.com/inite-ai/inite-auth-service/issues/258)) ([8f04894](https://github.com/inite-ai/inite-auth-service/commit/8f04894738066110ee8faa0ca394b571d6fe6b83))
* **oauth:** a product whose plan an organisation buys provisions the buyer's workspace ([#280](https://github.com/inite-ai/inite-auth-service/issues/280)) ([bd3a762](https://github.com/inite-ai/inite-auth-service/commit/bd3a762b33c56da43ee3c70e0d85e828fb195721))
* **oauth:** ask which account instead of answering as whoever is signed in ([#255](https://github.com/inite-ai/inite-auth-service/issues/255)) ([e1791d5](https://github.com/inite-ai/inite-auth-service/commit/e1791d5ad6a7133ddbb25af0431a97ceb2529fab))
* **oauth:** client ID metadata documents, RFC 9207 iss, break3 scopes ([94f580f](https://github.com/inite-ai/inite-auth-service/commit/94f580fceac57c6cc055e78e54e53a3666a164a4))
* **oauth:** client ID metadata documents, RFC 9207 iss, break3 scopes ([4c13916](https://github.com/inite-ai/inite-auth-service/commit/4c13916d696fda9f99e4d1afc906174a08556836))
* **oauth:** demo grant, a read-only 2 h token for a demo persona ([3b2a37b](https://github.com/inite-ai/inite-auth-service/commit/3b2a37b5a81f3adc666daa1d97a32233beb5391d))
* **oauth:** demo grant, a read-only 2 h token for a demo persona ([4de2a1a](https://github.com/inite-ai/inite-auth-service/commit/4de2a1a69289b4ba51e0e798869b7e4bb67efe6e))
* **oauth:** fund:read and fund:write scopes for inite.fund's MCP ([#263](https://github.com/inite-ai/inite-auth-service/issues/263)) ([a741db5](https://github.com/inite-ai/inite-auth-service/commit/a741db518335deb3554e2dd8370c1e451ceb7eb0))
* **oauth:** platform_role claim for INITE's own operators ([#262](https://github.com/inite-ai/inite-auth-service/issues/262)) ([0306073](https://github.com/inite-ai/inite-auth-service/commit/030607315acfb61a5e8964d84e2507b689939140))
* **oauth:** refresh reuse grace for concurrent refreshes; expires_in follows the access-token TTL ([#288](https://github.com/inite-ai/inite-auth-service/issues/288)) ([20e6f09](https://github.com/inite-ai/inite-auth-service/commit/20e6f09339d5dbfe13aa05e72fac6383ff8b8081))
* **oauth:** self-registered clients must name a resource (RFC 8707) ([ff66bf9](https://github.com/inite-ai/inite-auth-service/commit/ff66bf91bda31751d24b44b711b26770bed9278f))
* **oauth:** self-registered clients must name a resource (RFC 8707) ([628a0f6](https://github.com/inite-ai/inite-auth-service/commit/628a0f6fd4b8e16c504b7b294ab31e4110ea26c4)), closes [#307](https://github.com/inite-ai/inite-auth-service/issues/307)
* **oauth:** Telegram as a sign-in provider (Login Widget and Mini App initData) ([c0a77e8](https://github.com/inite-ai/inite-auth-service/commit/c0a77e8cd45feee8e1c9c575c1d310124f77c1e2))
* **oauth:** Telegram as a sign-in provider (Login Widget and Mini App initData) ([001f93a](https://github.com/inite-ai/inite-auth-service/commit/001f93adedf8a52e86228ef588be83c584435ddf))
* **oauth:** telegram_id claim for first-party clients, scope telegram ([04fa138](https://github.com/inite-ai/inite-auth-service/commit/04fa1388c52e46c63b96cded7cb4a8745af218ea))
* **oauth:** telegram_id claim for first-party clients, scope telegram ([#299](https://github.com/inite-ai/inite-auth-service/issues/299)) ([5562ff9](https://github.com/inite-ai/inite-auth-service/commit/5562ff91d416f18a388b26cd2ce02bedfd6e3918))
* **oauth:** the customer lane, passwordless storefront customers in the tenant's org ([3ee504c](https://github.com/inite-ai/inite-auth-service/commit/3ee504c813fe231215ffb9a13fb2d9827ace6890))
* **oauth:** the customer lane, passwordless storefront customers in the tenant's org ([3719693](https://github.com/inite-ai/inite-auth-service/commit/3719693cc7f3d4d1c8cbcf99903ac5c6fbff8ea4))
* **oauth:** the demo grant is on by default; DEMO_GRANT_ENABLED=false turns it off ([dff9ef1](https://github.com/inite-ai/inite-auth-service/commit/dff9ef1756ece730be59fef25e67932d63c86eec))
* **oauth:** the demo grant is on by default; DEMO_GRANT_ENABLED=false turns it off ([4748fae](https://github.com/inite-ai/inite-auth-service/commit/4748faeb781036510e571f413ccbd6bafe7cf9e7))
* **oauth:** the family tenant in the token (org_role, org_slug, demo) and the demo org seed ([21bd17e](https://github.com/inite-ai/inite-auth-service/commit/21bd17e6cf36fb71350d37724426e6f2d920ba6f))
* **oauth:** the family tenant in the token (org_role, org_slug, demo) and the demo org seed ([7f3753e](https://github.com/inite-ai/inite-auth-service/commit/7f3753e7ff3d4232d81753f63f78e70adaa58146))
* **scopes:** brain:erase, and break3-brain may hold it ([92c5b42](https://github.com/inite-ai/inite-auth-service/commit/92c5b42a27628a30bfe503cc793f859f69fb8123))
* **scopes:** brain:tenants, held by the B2B products' brain machine clients ([ae2fb16](https://github.com/inite-ai/inite-auth-service/commit/ae2fb16fde2838066be72536a6fd328489565882))
* **scopes:** brain:tenants, held by the B2B products' brain machine clients ([2fcab81](https://github.com/inite-ai/inite-auth-service/commit/2fcab813a808cc76178dcb15dbce30b81afa1928))
* **scopes:** the company products' tenant door scopes, &lt;product&gt;:read and :write ([#313](https://github.com/inite-ai/inite-auth-service/issues/313)) ([9374fa1](https://github.com/inite-ai/inite-auth-service/commit/9374fa14c31359427519e55f5b9030bb83c7e70e))
* **seo:** one company in the graph — the product is a node of INITE, not an Organization ([a437159](https://github.com/inite-ai/inite-auth-service/commit/a4371597ed65e48637cb546bf5d0259d99285802))
* **seo:** one company in the graph — the product is a node of INITE, not an Organization ([602c847](https://github.com/inite-ai/inite-auth-service/commit/602c84796f4642cdab929a70478ef9de1b0ed549))
* **seo:** the Brand carries the product's own logo and profiles ([a6417c1](https://github.com/inite-ai/inite-auth-service/commit/a6417c1147e6017994fcab132e49b8503115b332))
* **telegram:** the Login Widget on auth.inite.ai/login, its callback on the same host ([371c720](https://github.com/inite-ai/inite-auth-service/commit/371c720ff9db0a84b75417965bea06ee7e038d1b))
* **telegram:** the Login Widget on auth.inite.ai/login, its callback on the same host ([80c4225](https://github.com/inite-ai/inite-auth-service/commit/80c42257464812faba45488b2a6f4659199f7eed))


### Bug Fixes

* **admin:** users and OAuth clients require a superadmin ([6809c3d](https://github.com/inite-ai/inite-auth-service/commit/6809c3d01b27f9e739ca2b0569c248b257f295b7))
* **clients:** clients-apply runs in the production image ([#291](https://github.com/inite-ai/inite-auth-service/issues/291)) ([d72213e](https://github.com/inite-ai/inite-auth-service/commit/d72213e47f65b9e21e9c46b8cdebb8c54cc6591c))
* **deploy:** publish the API, Postgres and Redis on loopback only ([6571c57](https://github.com/inite-ai/inite-auth-service/commit/6571c572cfd65c99acee40b56cb3a529b049a8ab))
* **deploy:** remove only this repo's own images, never host-wide ([470b716](https://github.com/inite-ai/inite-auth-service/commit/470b71645ef90c49225b0cff593ade5241536ab7))
* **deploy:** remove only this repo's own images, never host-wide ([902ca7c](https://github.com/inite-ai/inite-auth-service/commit/902ca7cd37aacf883b260970b93fa91ba730998b))
* **deploy:** the Break3 bot token from one organization secret ([457e3fc](https://github.com/inite-ai/inite-auth-service/commit/457e3fc3a4d0e3f9d41e3d6d4501e7a58edf9ecf))
* **deploy:** the mTLS host's router ships only when its edge exists ([#257](https://github.com/inite-ai/inite-auth-service/issues/257)) ([cbf9b1d](https://github.com/inite-ai/inite-auth-service/commit/cbf9b1d866e099f18ab38ee3355a2a1c27902a48))
* **health:** /health reports the running release, not a hardcoded 1.1.0 ([#249](https://github.com/inite-ai/inite-auth-service/issues/249)) ([95b3615](https://github.com/inite-ai/inite-auth-service/commit/95b36150e287aabc9131a6de4aea164ada8c3035))
* **oauth:** a self-registered client binds only to a family resource ([#261](https://github.com/inite-ai/inite-auth-service/issues/261)) ([88e86a9](https://github.com/inite-ai/inite-auth-service/commit/88e86a966375e8504bc3e7839b8804b1b620c27a))
* **oauth:** bind post-logout redirect to its client; hold user grants to allowedScopes and own audience ([#264](https://github.com/inite-ai/inite-auth-service/issues/264)) ([dd1044e](https://github.com/inite-ai/inite-auth-service/commit/dd1044e31a1ca2b2e1913e269ea4a70fbb64d332))
* **oauth:** fetch client jwks_uri and back-channel logout URIs through an SSRF guard ([ac27262](https://github.com/inite-ai/inite-auth-service/commit/ac272622e7092a4ef65aec6e0a17ea21231d820f))
* **oauth:** fetch client jwks_uri and back-channel logout URIs through an SSRF guard ([bcaa8ab](https://github.com/inite-ai/inite-auth-service/commit/bcaa8aba01a622eac8dae0d1de7a5edc6c2fcf72))
* **oauth:** PKCE S256 on every code path; break3.app and floripa.info are family resources ([e1930a7](https://github.com/inite-ai/inite-auth-service/commit/e1930a768457cbe667d491e74dde2e49695c56ab))
* **oauth:** PKCE S256 on every code path; break3.app and floripa.info are family resources ([21b7559](https://github.com/inite-ai/inite-auth-service/commit/21b75591cc9dac6ec3d0a2bd36a07f9e8c3346ce))
* **oauth:** registration ignores unknown metadata; OAuth errors carry RFC codes ([288baae](https://github.com/inite-ai/inite-auth-service/commit/288baae405ccd365e54087e03e9a8ed6f44f820a))
* **oauth:** registration ignores unknown metadata; OAuth errors carry RFC codes ([e80a088](https://github.com/inite-ai/inite-auth-service/commit/e80a088d660f967f140ca77bb5890a71aeb75a4b))
* **ratelimit:** the client address is never a header the caller wrote ([5adbbfb](https://github.com/inite-ai/inite-auth-service/commit/5adbbfb44f07ea4492e8ba7cd7f125cd9f4fdb64))
* **schema:** sameAs lists only this site's own profiles ([#282](https://github.com/inite-ai/inite-auth-service/issues/282)) ([e12920d](https://github.com/inite-ai/inite-auth-service/commit/e12920dfdf3fa9f617744bee2b59594a17ec1c06))
* **scripts:** create-admin runs in the release image; Prisma 7 adapter in every script ([#241](https://github.com/inite-ai/inite-auth-service/issues/241)) ([d507e93](https://github.com/inite-ai/inite-auth-service/commit/d507e93f5e8fe6ee6a235b91183390bbf68d6ee7))
* **security:** /metrics answers the monitoring network only ([2c88dd8](https://github.com/inite-ai/inite-auth-service/commit/2c88dd89d926c63ced473c61ba8157d60937ed62))
* **security:** /metrics answers the monitoring network only ([eda3c09](https://github.com/inite-ai/inite-auth-service/commit/eda3c09936ec7021f97956cfbba31950c0ce15b7))
* **security:** scoped admins can't reach platform routes; unspoofable client IP; loopback-only ports ([e3f9156](https://github.com/inite-ai/inite-auth-service/commit/e3f9156ed702c12cf2e4141e17d94a1daa18ecab))
* **telegram:** collect fields in a Map so no key reaches a prototype ([cc65459](https://github.com/inite-ai/inite-auth-service/commit/cc654590825eace92817a9e7b86de7996475da79))

## [1.12.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.11.2...inite-auth-service-v1.12.0) (2026-10-16)


### Features

* **account:** INITE wallet in the account page ([#222](https://github.com/inite-ai/inite-auth-service/issues/222)) ([1aab6e4](https://github.com/inite-ai/inite-auth-service/commit/1aab6e4cdcc27d51fe0bef8ff2d939fded308e72))
* **account:** page to let a site charge the INITE wallet ([#224](https://github.com/inite-ai/inite-auth-service/issues/224)) ([b802d83](https://github.com/inite-ai/inite-auth-service/commit/b802d8380c73792e0fabc324ec570815dd79ae9f))
* **agents:** agents on their own — self-registered with their key, did:web as sub ([#226](https://github.com/inite-ai/inite-auth-service/issues/226)) ([e5f5e7d](https://github.com/inite-ai/inite-auth-service/commit/e5f5e7d4ef0d427af61e8b99c095fc385c207762))
* **agents:** an agent on its own may authenticate with its client secret ([#227](https://github.com/inite-ai/inite-auth-service/issues/227)) ([2301fbe](https://github.com/inite-ai/inite-auth-service/commit/2301fbe34ba57b9436b5fee5ce0611252ac9844e))
* **i18n:** Portuguese and Spanish sign-in, opened in the relying party's language ([#218](https://github.com/inite-ai/inite-auth-service/issues/218)) ([ab7ae84](https://github.com/inite-ai/inite-auth-service/commit/ab7ae84e9efab50f99feef32e8f63186e1721571))
* **oauth:** AI agents as principals — did:web per person×app, act claim, inite_wallet grants approved by passkey ([#221](https://github.com/inite-ai/inite-auth-service/issues/221)) ([d5a5130](https://github.com/inite-ai/inite-auth-service/commit/d5a513018f2794b1a112f83e9dbbe4730647302f))
* **oauth:** billing:account — the scope a client asks for to see a person's INITE purchases ([#229](https://github.com/inite-ai/inite-auth-service/issues/229)) ([d94fbba](https://github.com/inite-ai/inite-auth-service/commit/d94fbba0d289415631153c176075a063d5bfcd35))
* **oauth:** give a first-time user a workspace, behind a flag ([#194](https://github.com/inite-ai/inite-auth-service/issues/194)) ([8d2436c](https://github.com/inite-ai/inite-auth-service/commit/8d2436c8db635d703cf6d26566dfaaf0d1be08bf))
* **oauth:** MCP authorization for mikefluff — scopes, DCR scope cap, device-flow resource indicators ([#219](https://github.com/inite-ai/inite-auth-service/issues/219)) ([4827ab0](https://github.com/inite-ai/inite-auth-service/commit/4827ab0a8ba2f47c26caa08544db87cdc1145c80))
* **oauth:** remember consent, skip it for first-party apps, enforce it on prompt=none ([#204](https://github.com/inite-ai/inite-auth-service/issues/204)) ([cf43b43](https://github.com/inite-ai/inite-auth-service/commit/cf43b438feaae1c60714ef4e1a4a5652dd330bef))
* one migrate-deploy path for fresh installs and upgrades; linux/arm64 images ([#230](https://github.com/inite-ai/inite-auth-service/issues/230)) ([a75f38e](https://github.com/inite-ai/inite-auth-service/commit/a75f38ed333f71b91c8b99886357affefae62744))
* **ssf:** tell relying parties when an account is deleted ([#225](https://github.com/inite-ai/inite-auth-service/issues/225)) ([e13727e](https://github.com/inite-ai/inite-auth-service/commit/e13727ee4550ab7750c141aa105613a0c9196d07))
* wallet:pay scope, AI agents in the INITE wallet, and docs/README/landing ([#223](https://github.com/inite-ai/inite-auth-service/issues/223)) ([58fc4f1](https://github.com/inite-ai/inite-auth-service/commit/58fc4f1b1e37b47ff1a69584479ac6d9255658a6))


### Bug Fixes

* **oauth:** a dead refresh token answers invalid_grant, as RFC 6749 says ([#228](https://github.com/inite-ai/inite-auth-service/issues/228)) ([82ae530](https://github.com/inite-ai/inite-auth-service/commit/82ae530cd91c56e1f5caa4a2da24fccb09fb73c0))
* **oauth:** client_credentials honours the RFC 8707 resource indicator ([#231](https://github.com/inite-ai/inite-auth-service/issues/231)) ([637e006](https://github.com/inite-ai/inite-auth-service/commit/637e0069a5c9c4758d7f460f984ab057b0f29118))
* **oauth:** keep the token issuer under the max-lines ceiling ([a6e7f5b](https://github.com/inite-ai/inite-auth-service/commit/a6e7f5bf11542596b87ec13267fd50baf2da9ac5))
* **oauth:** refresh rotation keeps the RFC 8707 audience ([48227e8](https://github.com/inite-ai/inite-auth-service/commit/48227e8add3bd3a4472a883fd1bde1d0a923d360))
* **oauth:** refresh rotation keeps the RFC 8707 audience ([464cc7f](https://github.com/inite-ai/inite-auth-service/commit/464cc7fda87221fa897ecd21cb1db779af101b27))
* **oauth:** signing out of INITE signs the user out of the relying parties ([#207](https://github.com/inite-ai/inite-auth-service/issues/207)) ([d5bd427](https://github.com/inite-ai/inite-auth-service/commit/d5bd427c69992a4ce7cd635c5a6ac61826bf8a92))
* **passkey:** an account with a passkey starts by proving the email ([#206](https://github.com/inite-ai/inite-auth-service/issues/206)) ([b1d79a3](https://github.com/inite-ai/inite-auth-service/commit/b1d79a3dcabbc3fc616eb1c441f66b11bb92544e))

## [1.11.2](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.11.1...inite-auth-service-v1.11.2) (2026-09-06)


### Bug Fixes

* **dcr:** refuse a withheld grant instead of narrowing it silently ([#181](https://github.com/inite-ai/inite-auth-service/issues/181)) ([9c08a49](https://github.com/inite-ai/inite-auth-service/commit/9c08a4995fe6e9f3e4cb172ea37a58c155235cac))
* **oauth:** carry resource indicator through the interactive login ([#183](https://github.com/inite-ai/inite-auth-service/issues/183)) ([e8c843f](https://github.com/inite-ai/inite-auth-service/commit/e8c843f2ed513f980f8e730a9f0cadf716d44b74))

## [1.11.1](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.11.0...inite-auth-service-v1.11.1) (2026-09-03)


### Bug Fixes

* **account:** stop a backend blip from signing the user out ([#173](https://github.com/inite-ai/inite-auth-service/issues/173)) ([c315461](https://github.com/inite-ai/inite-auth-service/commit/c3154618b326a0161c769e3c27a1b3d8f4cda6f4))
* **oauth:** DCR must ignore unknown metadata, not reject it ([fe918b0](https://github.com/inite-ai/inite-auth-service/commit/fe918b04d093848ca91df5fdbf614548b6342162))
* **oauth:** DCR must ignore unknown metadata, not reject it ([91c59f4](https://github.com/inite-ai/inite-auth-service/commit/91c59f49e26c0cbad6210b84f2d4040ebd577329))

## [1.11.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.10.1...inite-auth-service-v1.11.0) (2026-09-01)


### Features

* **account:** rebuild /account on the design system and fix its flows ([#169](https://github.com/inite-ai/inite-auth-service/issues/169)) ([5e8dcbc](https://github.com/inite-ai/inite-auth-service/commit/5e8dcbcf2e6ee188bef5ee96e2c424ea2b8b4e85))
* **identity:** make TON wallet linking actually work, behind a flag ([#171](https://github.com/inite-ai/inite-auth-service/issues/171)) ([86d53f8](https://github.com/inite-ai/inite-auth-service/commit/86d53f87ad14b71293bf059f49c0b95d0988a60c))


### Bug Fixes

* **seo:** the robots file and the pages disagree ([eacc4e5](https://github.com/inite-ai/inite-auth-service/commit/eacc4e5646d0205096ad017d41cbc72ea272c2b4))
* **seo:** the robots file and the pages disagree ([301aa51](https://github.com/inite-ai/inite-auth-service/commit/301aa51257769bfcbcd7cdba9a0e29a7b395300e))

## [1.10.1](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.10.0...inite-auth-service-v1.10.1) (2026-08-08)


### Bug Fixes

* **deps:** clear all 30 Dependabot alerts, then upgrade everything else too ([#153](https://github.com/inite-ai/inite-auth-service/issues/153)) ([9818652](https://github.com/inite-ai/inite-auth-service/commit/98186529841de1cca20af03103f4383ca341b92a))
* **seo:** server-render the landing, add robots/sitemap/JSON-LD ([#151](https://github.com/inite-ai/inite-auth-service/issues/151)) ([2d93483](https://github.com/inite-ai/inite-auth-service/commit/2d934836cc6c74bc16d4e92a206d3a72548db923))

## [1.10.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.9.0...inite-auth-service-v1.10.0) (2026-07-17)


### Features

* **oauth:** brain-vertical integration — user identity, RAR E2E, agent policy channels ([#132](https://github.com/inite-ai/inite-auth-service/issues/132)) ([9b65e15](https://github.com/inite-ai/inite-auth-service/commit/9b65e15be3d05150ae1f10093fb9bc6b0f7d8f15))


### Bug Fixes

* **logging:** explicit newline replace ahead of the control-char sweep ([#135](https://github.com/inite-ai/inite-auth-service/issues/135)) ([57b3d5d](https://github.com/inite-ai/inite-auth-service/commit/57b3d5d6433f7a52c0779865c667c0fdd286b20d))
* **security:** CodeQL + Scorecard + dependency backlog sweep ([#134](https://github.com/inite-ai/inite-auth-service/issues/134)) ([63faa17](https://github.com/inite-ai/inite-auth-service/commit/63faa171789a85a65529680ca752dd984ec4cb13))

## [1.9.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.8.0...inite-auth-service-v1.9.0) (2026-07-11)


### Features

* **admin-ui:** SAML connections + runtime Settings admin sections ([#124](https://github.com/inite-ai/inite-auth-service/issues/124)) ([be5c803](https://github.com/inite-ai/inite-auth-service/commit/be5c80317275622a2afbeb422574344185721758))
* **admin-ui:** shared CopyButton + copy affordances + skeleton consistency ([#126](https://github.com/inite-ai/inite-auth-service/issues/126)) ([01e72fb](https://github.com/inite-ai/inite-auth-service/commit/01e72fb18452e3c5180c3dc3b21f5b1ddc70ae9e))
* **admin-ui:** Sheet focus-trap + unsaved-changes guard ([#125](https://github.com/inite-ai/inite-auth-service/issues/125)) ([b399d62](https://github.com/inite-ai/inite-auth-service/commit/b399d62c2d03be7bbd5dfe36340b558995969dda))
* **oauth:** mTLS client auth + certificate-bound tokens — RFC 8705 (behind MTLS_ENABLED) ([#117](https://github.com/inite-ai/inite-auth-service/issues/117)) ([526d5e0](https://github.com/inite-ai/inite-auth-service/commit/526d5e070c784025c9feafb999d026152ca793da))
* **oauth:** Rich Authorization Requests — RFC 9396 (behind RAR_ENABLED) ([#115](https://github.com/inite-ai/inite-auth-service/issues/115)) ([a410937](https://github.com/inite-ai/inite-auth-service/commit/a410937449c01064203ea736315986eb50c90c26))
* **saml:** ACS + session + signature-wrapping tests (RFC-adjacent SAML 2.0) ([#121](https://github.com/inite-ai/inite-auth-service/issues/121)) ([e4a6807](https://github.com/inite-ai/inite-auth-service/commit/e4a6807067526c6928935b278f548c9c20fa1835))
* **saml:** SAML 2.0 SP metadata + IdP connection provisioning (flagged) ([#120](https://github.com/inite-ai/inite-auth-service/issues/120)) ([2acd2ae](https://github.com/inite-ai/inite-auth-service/commit/2acd2ae8385ae664ae29ae0ddfb69fde9340a12c))
* **scim:** SCIM 2.0 Groups + discovery (RFC 7644, behind SCIM_ENABLED) ([#119](https://github.com/inite-ai/inite-auth-service/issues/119)) ([be5ea6f](https://github.com/inite-ai/inite-auth-service/commit/be5ea6ff0a0eac2b29816d91342a208774537804))
* **scim:** SCIM 2.0 Users provisioning at /scim/v2 (RFC 7644, flagged) ([#118](https://github.com/inite-ai/inite-auth-service/issues/118)) ([b669160](https://github.com/inite-ai/inite-auth-service/commit/b66916073e4f814fddb3d02c72e4e2a3516df1de))
* **settings:** DB-backed runtime settings store + admin API ([#123](https://github.com/inite-ai/inite-auth-service/issues/123)) ([4d1bbe7](https://github.com/inite-ai/inite-auth-service/commit/4d1bbe7f93e838c5d15004b3f0cf6ae8c4e61ef0))

## [1.8.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.7.0...inite-auth-service-v1.8.0) (2026-07-10)


### Features

* **admin-ui:** surface audit-log export + user revoke-sessions ([#110](https://github.com/inite-ai/inite-auth-service/issues/110)) ([92f9cb5](https://github.com/inite-ai/inite-auth-service/commit/92f9cb5ff31f219872ec143b7847a43b7526d99a))
* **audit:** sortable columns in the audit log (backend + UI) ([#114](https://github.com/inite-ai/inite-auth-service/issues/114)) ([52fd944](https://github.com/inite-ai/inite-auth-service/commit/52fd9443d903e150b659fa7b7dd52ad4f176f498))
* **orgs:** edit custom role permissions (backend + UI) ([#112](https://github.com/inite-ai/inite-auth-service/issues/112)) ([b6c93d5](https://github.com/inite-ai/inite-auth-service/commit/b6c93d5b9e9d51d1242c38b8052abb1ddf7f1655))
* **ssf:** enable/disable a stream without deleting it (backend + UI) ([#113](https://github.com/inite-ai/inite-auth-service/issues/113)) ([174ad05](https://github.com/inite-ai/inite-auth-service/commit/174ad0558e052612c7cf5039d926a2db9e021918))

## [1.7.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.6.0...inite-auth-service-v1.7.0) (2026-07-08)


### Features

* **admin-ui:** Federation connections section (E-frontend) ([b87773e](https://github.com/inite-ai/inite-auth-service/commit/b87773e46d17a87ca6414f1e1ba11179f17a6e90))
* **admin-ui:** OAuth client token-endpoint auth method (B) ([3c5ff98](https://github.com/inite-ai/inite-auth-service/commit/3c5ff985fc25ef0344205800381fa378a7a30870))
* **admin-ui:** Organizations & RBAC section (C) ([6ce3ed5](https://github.com/inite-ai/inite-auth-service/commit/6ce3ed5634d8c3f372f3f8709e4ddb8fe285c583))
* **admin-ui:** Organizations, Shared Signals, Connections tabs + client auth method + god-file gate ([c0dc3ef](https://github.com/inite-ai/inite-auth-service/commit/c0dc3ef81d3ff4348237a382d6ebec088dc21363))
* **admin-ui:** Shared Signals (SSF/CAEP) streams section (D) ([bba28e8](https://github.com/inite-ai/inite-auth-service/commit/bba28e8d40e7fa085ecd3b7a1c9a0de6ebaf7910))
* **admin:** accept token_endpoint_auth_method + jwks on admin client CRUD ([3d250f4](https://github.com/inite-ai/inite-auth-service/commit/3d250f48d926f732f78da028b5d21f9861e1b74a))
* **admin:** accept token_endpoint_auth_method + jwks on admin client CRUD ([cf484b0](https://github.com/inite-ai/inite-auth-service/commit/cf484b02375ead87b3cf84d1b498613a7f7e158d))
* **federation:** DB-backed provider config + admin CRUD (E-backend) ([2cc08ab](https://github.com/inite-ai/inite-auth-service/commit/2cc08ab1356c81ea490bcf3ab1d9fad72ec3c0b8))
* **federation:** DB-backed provider config + admin CRUD (E-backend) ([de5c66a](https://github.com/inite-ai/inite-auth-service/commit/de5c66a8478de8fe755ab6f5a0c8b804a7f68ee2))

## [1.6.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.5.0...inite-auth-service-v1.6.0) (2026-07-07)


### Features

* **jwks:** signing-key rotation with overlapping kids ([0de91aa](https://github.com/inite-ai/inite-auth-service/commit/0de91aa0bc6bd40f66f47ecd29ee950a643150bd))
* **jwks:** support signing-key rotation with overlapping kids ([57e4cab](https://github.com/inite-ai/inite-auth-service/commit/57e4cabc8e619479123d268a3fced0d971878538))
* **oauth:** private_key_jwt client auth (RFC 7523) + signed request objects (RFC 9101) ([acdd640](https://github.com/inite-ai/inite-auth-service/commit/acdd6407224b7878532ef62f609ac73a0785692e))
* **oauth:** private_key_jwt client auth (RFC 7523) + signed request objects (RFC 9101) ([b20a563](https://github.com/inite-ai/inite-auth-service/commit/b20a56319c0688e4b74081727b56d17f46820045))
* **rbac:** organizations, memberships & relational RBAC ([0b9ce60](https://github.com/inite-ai/inite-auth-service/commit/0b9ce60eed48fd2d15509dc4be203470c515e67d))
* **rbac:** organizations, memberships & relational RBAC ([8e1b560](https://github.com/inite-ai/inite-auth-service/commit/8e1b560fbe529f4c8b6d1238efdc3cfe08795449))
* **security:** encrypt TOTP 2FA secrets at rest (AES-256-GCM) ([825c7fd](https://github.com/inite-ai/inite-auth-service/commit/825c7fdf6b42ad8d88340c4923184726adc09962))
* **security:** encrypt TOTP 2FA secrets at rest (AES-256-GCM) ([daf8840](https://github.com/inite-ai/inite-auth-service/commit/daf88406147ee32d8f7f1cea4423e8a81689e1f8))
* **ssf:** CAEP / OpenID Shared Signals transmitter ([3851866](https://github.com/inite-ai/inite-auth-service/commit/38518664e7b64be8bba3718a76aa43a5bb644489))
* **ssf:** CAEP / OpenID Shared Signals transmitter ([aea0cf2](https://github.com/inite-ai/inite-auth-service/commit/aea0cf2d213dad88b22bf2185acb92f103d997c0))


### Bug Fixes

* **migration:** make 0015 org-role seed robust + idempotent ([eb0869f](https://github.com/inite-ai/inite-auth-service/commit/eb0869febdad0bcd48c497b4f47a6538d4096031))
* **migration:** make 0015 org-role seed robust + idempotent ([e2fd4d8](https://github.com/inite-ai/inite-auth-service/commit/e2fd4d8b27d8df3e93d4b52925d7b9e74ab6de18))
* **sessions:** correct revoke endpoint paths; add RFC 9700 self-audit ([89243ed](https://github.com/inite-ai/inite-auth-service/commit/89243edcbe2304ba9fc0b7fb1cf541d970a5d78d))
* **sessions:** correct revoke endpoint paths; add RFC 9700 self-audit ([e2e73fe](https://github.com/inite-ai/inite-auth-service/commit/e2e73fe4a773c7107d4efbc4953d29b826d67597))

## [1.5.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.4.0...inite-auth-service-v1.5.0) (2026-07-07)


### Features

* **frontend:** forward RFC 8707 resource through the interactive OAuth flow ([#81](https://github.com/inite-ai/inite-auth-service/issues/81)) ([03962e0](https://github.com/inite-ai/inite-auth-service/commit/03962e0e9c608936214661844451a66427bd0eae))
* **oauth:** reaper for stale unused DCR clients (anti-abuse) ([#83](https://github.com/inite-ai/inite-auth-service/issues/83)) ([f02924c](https://github.com/inite-ai/inite-auth-service/commit/f02924c2f448a345ee77df27c5d21165177a7250))

## [1.4.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.3.0...inite-auth-service-v1.4.0) (2026-07-07)


### Features

* **auth:** Sign-In With Ethereum (EIP-4361) wallet login ([#71](https://github.com/inite-ai/inite-auth-service/issues/71)) ([b60ee57](https://github.com/inite-ai/inite-auth-service/commit/b60ee57ad085ddee5b168b9bc45d6813ca265d2e))
* **frontend:** step-up MFA "enter code" widget (P0-5 follow-up) ([#67](https://github.com/inite-ai/inite-auth-service/issues/67)) ([2066810](https://github.com/inite-ai/inite-auth-service/commit/206681098d128e2b2c6392f60d877e8445c1f9be))
* **oauth:** OAuth-for-MCP bundle — RFC 8414 + 9728 metadata + RFC 7591 DCR ([#68](https://github.com/inite-ai/inite-auth-service/issues/68)) ([91943d4](https://github.com/inite-ai/inite-auth-service/commit/91943d417db28c941f50e09e1bd854e109d52bab))
* **oauth:** RFC 8707 Resource Indicators for authorization_code ([#72](https://github.com/inite-ai/inite-auth-service/issues/72)) ([c6d6f5c](https://github.com/inite-ai/inite-auth-service/commit/c6d6f5cc7dff9afb9e1efef6a760fbbd0983c959))
* Token Exchange (RFC 8693) + max-lines:300 gate + god-file splits ([#49](https://github.com/inite-ai/inite-auth-service/issues/49)) ([2413ab8](https://github.com/inite-ai/inite-auth-service/commit/2413ab83308b1548ee9d0a5697b8c54416cd79a7))

## [1.3.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.2.0...inite-auth-service-v1.3.0) (2026-06-28)


### Features

* **frontend:** email OTP login method (completes P0-5 UI) ([#47](https://github.com/inite-ai/inite-auth-service/issues/47)) ([e915d00](https://github.com/inite-ai/inite-auth-service/commit/e915d00dd28106f202c440c268c285faa990b007))

## [1.2.0](https://github.com/inite-ai/inite-auth-service/compare/inite-auth-service-v1.1.0...inite-auth-service-v1.2.0) (2026-06-28)


### Features

* P0 SOTA floor — federation, OTP, step-up, audit export + strict gates + dep-security patches ([#44](https://github.com/inite-ai/inite-auth-service/issues/44)) ([5fe9e12](https://github.com/inite-ai/inite-auth-service/commit/5fe9e125042524eae0fae0229e993e3c31367495))


### Bug Fixes

* **ci:** run gitleaks via CLI and make dependabot titles conventional ([a648b54](https://github.com/inite-ai/inite-auth-service/commit/a648b54dcea8710291f1a3ff5a981b872cb4a316))

## [1.1.0] — 2026-05-20

### Added

- **OAuth 2.0 Device Authorization Grant (RFC 8628)** — new endpoints
  `POST /v1/oauth/device_authorization`, `GET /v1/oauth/device`,
  `POST /v1/oauth/device/approve`; new grant
  `urn:ietf:params:oauth:grant-type:device_code` on `/v1/oauth/token`.
- **Pushed Authorization Requests (RFC 9126)** — new endpoint
  `POST /v1/oauth/par`; `/v1/oauth/authorize` accepts `request_uri`.
- **DPoP sender-constrained tokens (RFC 9449)** — `client_credentials`
  grant accepts a `DPoP` proof header and binds `cnf.jkt` into the
  access token; `token_type` flips to `"DPoP"`.
- **OIDC Back-Channel Logout** —
  `OAuthClient.backchannelLogoutUri`; `/v1/oauth/logout` fans out
  signed `logout_token`s. Discovery doc advertises
  `backchannel_logout_supported`.
- **ACR/AMR step-up** — `/v1/oauth/authorize` accepts `acr_values`;
  login handlers tag the session AMR (`pwd`, `magic-link`, `fido`);
  `id_token` carries `amr` + `acr`, survives refresh rotation.
- **HIBP password breach check** — opt-in via `HIBP_ENABLED=true`,
  applied to register / reset paths via k-anonymity range API.
- **Idempotency-Key** — interceptor on `/v1/oauth/token` and
  `/v1/oauth/par`. Duplicate retries within 24 h return the cached
  response; same key + different body returns 400.
- **Prometheus `/metrics`** — token issue/fail counters,
  latency histogram by grant, auth attempts, lockouts, audit-log
  write failures, default node runtime metrics.
- **OpenTelemetry tracing** — opt-in via
  `OTEL_EXPORTER_OTLP_ENDPOINT`. Auto-instrumentations for
  http/express/pg/redis. Graceful flush on SIGTERM.
- **Correlation IDs** — `RequestContextMiddleware` propagates
  `X-Request-Id` (or generates UUID) through AsyncLocalStorage so
  every log line and audit row carries it.
- **Tenant isolation** — `companyId` denormalised onto
  `oauth_audit_log` / `refresh_tokens` / `authorization_codes`.
  `GET /v1/admin/audit-log` with scope helper: superadmin sees all
  tenants, scoped admins only their `companyId`.
- **Account lockout** — `User.failedLoginCount` + `lockoutUntil`,
  exponential backoff from the 5th miss (1m → 5m → 15m → 1h → 24h).
- **Per-account login throttler** — `LoginEmailThrottlerGuard` keys
  on lowercased email so credential-stuffing across IPs hits a
  single bucket per victim.
- **Client-secret rotation with grace window** —
  `OAuthClient.previousSecretHash` + `previousSecretExpiresAt`.
  `POST /v1/admin/oauth-clients/:id/rotate-secret` accepts
  `{graceWindowSeconds, force}` (default 24 h, cap 7 d).
- **OIDC nonce binding** — `AuthorizationCode.nonce` +
  `RefreshToken.nonce`; embedded into `id_token`, survives refresh.
- **OAuth audit log** — durable `oauth_audit_log` table covering
  token issuance / failures / client lifecycle / secret rotation.
  Required for compliance forensics independent of container logs.
- **Readiness probe** — `GET /ready` pings DB + Redis, 503 on
  degraded; `GET /health` stays a no-dependency liveness probe.
- **Graceful shutdown** — `enableShutdownHooks()` + SIGTERM/SIGINT
  handlers for the session-store Redis client.
- **WebAuthn attestation** — default upgraded from `'none'` to
  `'direct'`; configurable via `WEBAUTHN_ATTESTATION_TYPE`.

### Changed

- **URI versioning**: all app endpoints moved to `/v1/...`.
  `/.well-known/*`, `/health`, `/ready`, `/metrics` stay neutral.
  OIDC discovery doc updated.
- **JWT crypto-agility**: production hard-fails when
  `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY` missing — silent HS256
  fallback removed. Explicit `algorithms` allow-list on both sign
  and verify paths blocks alg-confusion and `none` attacks.
- **`oauth_clients`**: `companyId`, `allowedAudiences`,
  `allowedGrants`, `previousSecretHash`,
  `previousSecretExpiresAt`, `backchannelLogoutUri` columns added.
- **`authorization_codes`**: `companyId`, `nonce`, `acrValues`,
  `amr` columns added.
- **`refresh_tokens`**: `companyId`, `nonce`, `amr` columns added.

### Migrations

- `0006_user_account_lockout`
- `0007_oauth_nonce_and_secret_rotation`
- `0008_tenant_isolation_companyid`
- `0009_oidc_backchannel_acr`
- `0010_device_authorization`

All additive. Backfills (where present) are idempotent.

### Breaking

- All non-spec endpoints now live under `/v1`. Spec endpoints
  (`/.well-known/openid-configuration` etc.) unchanged. RPs that
  hard-coded `/oauth/...` will 404 — point them at the discovery
  doc, which now advertises `/v1/oauth/...`.

## [1.0.0] — 2026-03-17

Initial release.
