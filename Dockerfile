FROM rust:1.97-bookworm AS build
WORKDIR /work
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
RUN cargo build --release --locked

FROM debian:bookworm-slim
WORKDIR /app
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /work/target/release/chess-trainer /usr/local/bin/chess-trainer
COPY static/ static/
COPY puzzles/subset.csv puzzles/subset.csv
COPY openings/ openings/
RUN mkdir /data && chown 10001:10001 /data
ENV HOST=0.0.0.0 PORT=8080 CHESS_DB=/data/chess.db
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["bash","-ec","exec 3<>/dev/tcp/127.0.0.1/$PORT; printf 'GET /api/health HTTP/1.0\\r\\n\\r\\n' >&3; grep -q '^HTTP/1.1 200 ' <&3"]
CMD ["chess-trainer"]
