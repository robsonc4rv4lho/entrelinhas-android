# Entrelinhas offline-first

## Como funciona

- O check-in e o histórico são gravados primeiro no IndexedDB do aplicativo.
- O app Android abre a interface a partir dos arquivos empacotados no APK; não precisa baixar a interface pela internet.
- Cada instalação cria sua própria identidade anônima no primeiro acesso à internet.
- Os registros pendentes são enviados ao Supabase quando a conexão está disponível.
- Os registros locais permanecem no aparelho depois da sincronização.
- Uma exclusão feita offline fica em fila e é aplicada à nuvem quando a conexão retorna.

## Configuração única no Supabase

No projeto `entrelinhas-prod`, habilite **Allow anonymous sign-ins** em Authentication → Sign In / Providers (provedor Anonymous). O arquivo `supabase/config.toml` também ativa esse recurso para ambientes locais.

A função Edge `entrelinhas-api` precisa ser implantada depois da integração. O deploy existente é acionado quando as alterações chegam à branch `main`.

## Limites importantes

- Não há e-mail, senha ou cadastro.
- Cada aparelho recebe uma identidade própria; os registros de aparelhos diferentes não se misturam.
- Uma identidade anônima não pode ser recuperada em outro aparelho. Desinstalar o app, limpar os dados do Android ou perder o aparelho antes da sincronização pode causar perda dos registros locais e impedir acesso à identidade na nuvem.
- O armazenamento local é persistente, mas não substitui um backup.
- A sincronização precisa de internet pelo menos uma vez para criar a identidade anônima e enviar os registros.
- A versão web hospedada no GitHub Pages ainda depende de carregar a página pela internet; o funcionamento totalmente offline descrito aqui é garantido para o APK com os arquivos incluídos no pacote.

## Teste recomendado

1. Instale o APK em um aparelho de teste.
2. Abra o app com internet e aguarde a preparação inicial da identidade anônima.
3. Ative o modo avião e registre um dia.
4. Feche e abra o app ainda sem internet; confirme que o registro continua no histórico.
5. Desative o modo avião e aguarde a sincronização.
6. Confirme que o status muda para **Sincronizado** e que o registro continua no histórico.
7. Instale o APK em outro aparelho: ele deve começar com um histórico independente.
