FROM python:3.13-slim AS runner
RUN useradd --create-home -u 10001 lab && mkdir /work && chown lab /work
COPY sdk /opt/sdk
COPY runner /opt/runner
ENV PYTHONPATH=/opt/sdk PYTHONDONTWRITEBYTECODE=1 HOME=/work
WORKDIR /work
USER lab
CMD ["python","-c","import harness_sdk"]

FROM node:22-slim AS ui
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend .
RUN npm run build

FROM python:3.13-slim AS deps
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY requirements*.txt ./
RUN pip install --no-cache-dir -r requirements-lock.txt

FROM deps AS app
WORKDIR /app
COPY templates templates
COPY backend .
COPY --from=ui /web/dist static
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
CMD ["uvicorn","main:app","--host","0.0.0.0","--port","3000","--no-proxy-headers"]
