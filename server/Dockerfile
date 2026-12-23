FROM mcr.microsoft.com/playwright:v1.63.0-noble
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PROFILE_DIR=/data/profile
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY index.js browser.js agent.js proxy.js ./
COPY public ./public
RUN mkdir -p /data/profile && chown -R pwuser:pwuser /data
USER pwuser
CMD ["sh", "-c", "rm -f /data/profile/Singleton*; exec node index.js"]
