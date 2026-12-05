## frontend/Dockerfile
## Multi-stage Docker image for SyncHub React frontend
##
## Stage 1 (builder): npm install + vite build
## Stage 2 (runtime): nginx serving static files + API proxy
##
## The VITE_API_BASE_URL build arg sets the backend URL baked into the JS bundle.
## Override at build time:
##   docker build --build-arg VITE_API_BASE_URL=https://api.yourdomain.com -t synchub-frontend .

# ── Stage 1: Build ────────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

# Copy package files first (for caching)
COPY package.json package-lock.json* ./
RUN npm ci --prefer-offline

# Accept backend URL as build argument
ARG VITE_API_BASE_URL=http://localhost:8000
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL

# Copy source and build
COPY . .
RUN npm run build

# ── Stage 2: Runtime (nginx) ──────────────────────────────────────────────────
FROM nginx:1.25-alpine AS runtime

# Remove default nginx config
RUN rm /etc/nginx/conf.d/default.conf

# Our nginx config: serve static files + proxy /api to backend
COPY <<EOF /etc/nginx/conf.d/synchub.conf
server {
    listen 80;
    root /usr/share/nginx/html;
    index index.html;

    # Handle React Router client-side routing
    location / {
        try_files \$uri \$uri/ /index.html;
    }

    # Security headers
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    # Cache static assets aggressively
    location ~* \.(js|css|png|jpg|svg|ico|woff2)$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # No cache for index.html (so new deployments are picked up)
    location = /index.html {
        add_header Cache-Control "no-cache, no-store, must-revalidate";
    }
}
EOF

# Copy built files from builder
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
