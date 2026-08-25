# Reproducible build environment for the Windows installer.
#
# NanoCapture itself cannot run in a container: it needs the real Windows
# desktop for screen pixels, global hotkeys, the clipboard and the tray. What
# this image gives you is a pinned toolchain (Node + electron-builder + Wine)
# that turns the source into dist_electron/NanoCapture Setup x.y.z.exe without
# depending on whatever happens to be installed on the host.
FROM electronuserland/builder:wine

ENV npm_config_update_notifier=false \
    npm_config_fund=false \
    npm_config_audit=false \
    ELECTRON_CACHE=/root/.cache/electron \
    ELECTRON_BUILDER_CACHE=/root/.cache/electron-builder

WORKDIR /project

# Dependencies are installed into the image so a plain `docker compose run`
# starts warm; the compose file keeps them in a volume so the Linux tree never
# overwrites the host's native node_modules.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

CMD ["npm", "run", "dist"]
