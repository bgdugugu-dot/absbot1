FROM node:22-trixie-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN sed -i 's/^Components: main$/Components: main contrib/' /etc/apt/sources.list.d/debian.sources \
 && apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl locales tzdata tigervnc-standalone-server openbox xdotool xclip x11-xserver-utils ffmpeg \
    fonts-liberation fonts-dejavu-core fonts-noto-color-emoji fonts-noto-cjk \
 && sed -i 's/^# *\(fr_FR\|en_US\).UTF-8/\1.UTF-8/' /etc/locale.gen && locale-gen \
 && rm -rf /var/lib/apt/lists/*
# Changes every month, so running the setup again brings in a current Chrome.
ARG CHROME_MONTH=0
RUN echo "$CHROME_MONTH" && apt-get update \
 && curl -fsSLo /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
 && apt-get install -y --no-install-recommends /tmp/chrome.deb && rm -rf /tmp/chrome.deb /var/lib/apt/lists/*
RUN useradd --uid 1001 --create-home app && install -d -m 1777 /tmp/.X11-unix && install -d -o app /data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY *.js openbox.xml ./
ENV NODE_ENV=production HOST=0.0.0.0 DATA_DIR=/data LANG=fr_FR.UTF-8 HOME=/home/app
# Starts as root only to hand /data to the ordinary user that runs everything else.
CMD ["sh", "-c", "chown -R app:app /data && exec setpriv --reuid=app --regid=app --init-groups node index.js"]
