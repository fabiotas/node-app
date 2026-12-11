# Testes do backend

Use Node.js 20 e Docker. Na raiz do repositório:

```sh
npm ci --ignore-scripts
npm test
bash scripts/test-mongo.sh start
TEST_MONGODB_URI='mongodb://127.0.0.1:27031/areahub_regression?replicaSet=rs0&directConnection=true' npm run test:integration
bash scripts/test-mongo.sh stop
```

A integração usa apenas o banco descartável, fixa a data no processo de teste e intercepta mensagens do WAHA e chamadas à OpenAI. Nenhum segredo real é necessário. O check obrigatório `pilot-checks` executa as duas suítes.

## Promoção para produção

1. Valide as PRs em `codex/whatsapp-pilot` e promova pelas PRs protegidas para `main`.
2. Após o build oficial do backend, **Promote tested ÁreaHub images** roda a regressão do par atual de imagens. Quando somente o frontend muda, o mesmo workflow procura automaticamente um novo par a cada 10 minutos, após a publicação das imagens oficiais. O agendamento pode atrasar no GitHub. Use **Run workflow** com os SHAs completos dos dois repositórios apenas para reexecutar manualmente.
3. Confirme no resumo do job os digests testados. O workflow publica o marcador do par somente após a suíte passar. O timer da VPS instala os mesmos digests, valida a saúde e conserva o retorno para a configuração anterior se o deploy falhar.

Para repetir a suíte completa localmente, informe `TEST_API_IMAGE` e `TEST_FRONTEND_IMAGE` usando referências por digest, a mesma `TEST_MONGODB_URI` e um diretório temporário vazio em `TEST_TRANSPORT_DIR`. Rode `bash scripts/test-stack.sh`. Para incluir a validação por navegador, instale Playwright 1.66.0 com Chromium e informe o caminho absoluto do pacote em `TEST_PLAYWRIGHT_PATH`.

Se um teste falhar, a versão atual continua atendendo. Corrija em uma nova PR e valide o novo par. O script em uso na VPS deve ser a versão de `scripts/deploy-production.sh` do backend que exige o marcador.
