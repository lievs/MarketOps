FROM node:22-bookworm-slim AS web
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ .
RUN npm run build

FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MARKETOPS_DATA=/var/lib/marketops MARKETOPS_FRONTEND=/app/frontend/dist
RUN groupadd --system marketops && useradd --system --gid marketops marketops && mkdir -p /var/lib/marketops && chown marketops:marketops /var/lib/marketops
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY --chown=marketops:marketops backend/ ./backend/
COPY --chown=marketops:marketops extensions/ ./extensions/
COPY --from=web --chown=marketops:marketops /src/dist ./frontend/dist
ENV PYTHONPATH=/app/backend
USER marketops
EXPOSE 3000
CMD ["sh", "-c", "alembic -c backend/alembic.ini upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port 3000"]
