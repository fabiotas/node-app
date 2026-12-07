FROM node:20-slim

RUN apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copiar arquivos de dependências
COPY package*.json ./

# Instalar dependências
RUN npm install

# Copiar código fonte
COPY . .

# Expor porta
EXPOSE 3000

# Argumentos de build (apenas para variáveis não-sensíveis)
ARG PORT=3000
ARG NODE_ENV=development
ARG JWT_EXPIRES_IN=7d

# Variáveis de ambiente (apenas não-sensíveis)
ENV PORT=${PORT}
ENV NODE_ENV=${NODE_ENV}
ENV JWT_EXPIRES_IN=${JWT_EXPIRES_IN}

# Configuration is injected at runtime by Compose or the hosting environment.
CMD ["node", "src/server.js"]
