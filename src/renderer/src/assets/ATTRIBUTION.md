Third-party service marks identify the services opened by Sofa Launcher. They remain the property of their respective owners.

- `audible.png`: Audible's official orange symbol, downloaded from the logo linked by [Audible UK](https://www.audible.co.uk/): https://m.media-amazon.com/images/G/01/SearchExcellence/QueryTriage/Signpost/audible.png
- `fountain.svg`: Fountain's official symbol from the footer of [Fountain](https://fountain.fm/): https://web-assets.fountain.fm/assets/logos/fountain-transparent-2f572113.svg

- `jellyfin.svg`: Jellyfin's banner for dark backgrounds, from the project's branding repository (CC BY-SA 4.0): https://github.com/jellyfin/jellyfin-ux/blob/master/branding/SVG/banner-dark.svg
- `jellyseerr.svg`: Jellyseerr's full logo as shipped with release v2.7.3: https://github.com/seerr-team/seerr/blob/v2.7.3/public/logo_full.svg
- `home-assistant.png`: Home Assistant's logo for dark backgrounds, from its brands site: https://brands.home-assistant.io/_/homeassistant/dark_logo@2x.png
- `netflix.svg`, `youtube.svg`, `tidal.svg`, `disney-plus.svg`, `bbc-iplayer.svg`, `spotify.svg`: vector copies of each service's wordmark from Wikimedia Commons (files "Netflix 2015 logo", "YouTube Logo 2017", "Tidal (service) logo", "Disney+ logo", "BBC iPlayer (2021)", "Spotify logo with text"). TIDAL's and Disney+'s are recoloured white in CSS for their dark tiles.
- `microsoft-edge.svg`: Microsoft Edge's symbol, the vector copy on Wikimedia Commons (file "Microsoft Edge logo (2019).svg"): https://commons.wikimedia.org/wiki/Special:FilePath/Microsoft_Edge_logo_(2019).svg (retrieved 10 November 2026; checked to contain only shapes and gradients, no scripts or links).
- `prime-video.png`: Prime Video’s official white wordmark with smile, from the footer of [Prime Video](https://www.primevideo.com/): https://m.media-amazon.com/images/G/02/digital/video/acquisition/logo/pv_logo_white._CB548648705_.png

- `backgrounds/*.jpg`: home-screen backdrops generated for this project with OpenAI image models (no third-party artwork). The six stage pictures (`pavement-lights`, `glove-and-hat`, `toe-stand`, `moonlit-night`, `stage-lean`, `moonwalk`) show props and anonymous silhouettes only; they were cropped to 16:9, and `stage-lean` and `moonwalk` are mirrored so their subjects sit to the right of the tiles. They are 3840×2160: upscaled from the original 1920×1080 with Real-ESRGAN (`realesrgan-x4plus`, which also removes JPEG speckle), then resized with Lanczos and saved at quality 95. `backgrounds/thumbs/` holds 640×360 copies for the Background picker. The three Christmas pictures (`snowy-night`, `fairy-lights`, `tree-glow`) were generated at 1536×1024, upscaled the same way, cropped to 16:9 (keeping the bottom) and saved at quality 92 to stay under 1 MB each; they show no people and no third-party artwork.

Retrieved 9 November 2026. Assets are bundled locally so drawing a tile does not contact these services.

- `containers/*.svg`: icons for the Docker tile and the containers view, from [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) (Apache License 2.0), downloaded from `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/<name>.svg` on 10 November 2026 and checked to contain no scripts or external references: bitcoin, crowdsec, docker, flaresolverr, frigate, gluetun, home-assistant, jellyfin, jellyseerr, lnbits, mariadb, mosquitto, neo4j, nextcloud, nginx, nginx-proxy-manager, ollama, open-webui, postgres, prowlarr, radarr, redis, sonarr, transmission, watchtower, wireguard, zigbee2mqtt. The logos they depict remain trademarks of their owners.

- `donate-lightning.svg`: a QR code made for this project (no third-party artwork). It encodes `LIGHTNING:` followed by the LNURL-pay form of the Lightning address in `src/shared/project.ts`, that is the bech32 (`lnurl`) encoding of `https://<host>/.well-known/lnurlp/<name>`, in upper case, at error-correction level M. If the address changes, the picture must be made again.

- Demo pictures for screenshots are not in this folder and are not shipped with the app: see `docs/demo-art/README.md` for where each comes from.
