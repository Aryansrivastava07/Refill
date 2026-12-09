FROM python:3.12-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*

COPY worker /app/worker
RUN pip install --no-cache-dir -e /app/worker

CMD ["python", "-m", "worker.cli", "crawl", "--profile=fresh-india"]
