# One image with the multiplayer server and the built client.
#   docker build -t orbital . && docker run -p 10000:10000 -e ORBITAL_ORIGINS=http://localhost:10000 orbital

FROM golang:1.27-bookworm AS go

# The client build compiles /sim to WebAssembly, so it needs Go as well as Node.
FROM node:24-bookworm-slim AS web
COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH
WORKDIR /src
COPY go.work ./
COPY sim ./sim
COPY server ./server
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci --no-audit --no-fund
COPY web ./web
RUN cd web && npm run build

FROM golang:1.27-bookworm AS server
WORKDIR /src
COPY go.work ./
COPY sim ./sim
COPY server ./server
RUN cd server && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/orbital-server .

# No shell, no package manager, not root.
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=server /out/orbital-server /app/orbital-server
COPY --from=web /src/web/dist /app/dist
ENV ORBITAL_ADDR=0.0.0.0:10000
EXPOSE 10000
USER nonroot
ENTRYPOINT ["/app/orbital-server", "-static", "/app/dist"]
