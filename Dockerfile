FROM node:26-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends apache2-utils poppler-utils \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json server.js ./
COPY migrations ./migrations
COPY public ./public
ENV NODE_ENV=production
ENV DATABASE_PATH=/app/storage/skillbridge.sqlite
ENV UPLOAD_DIR=/app/storage/cvs
ENV POPPLER_BIN=pdftotext
EXPOSE 3000
CMD ["node","server.js"]
