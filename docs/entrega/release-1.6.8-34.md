# AlvoPrompter 1.6.8 — candidato nativo 34

Revisão em 14 de dezembro de 2026 com a skill `experiencia-e-lancamento`. Código funcional: `20d76c22743a7a7f2ebc4813ce5a642dd1db3870` e ajuste de retomada `6a3b6836a40658d07359f91bf4f9f9f68c879f6c`.

## Correções

- O modo de voz do iPhone usava velocidade fixa ao ativar a câmera. A nova ponte de reconhecimento usa amostras de áudio da própria sessão de captura, sem abrir outro microfone durante a filmagem. Solicita permissão de reconhecimento; prefere processamento no aparelho quando suportado. A integração simultânea exige iOS 16 ou posterior e disponibilidade real da saída de áudio. Em falha, o texto pausa e o vídeo continua; velocidade automática depende de escolha explícita.
- O alinhamento considera frases próximas à posição de leitura e substitui hipóteses intermediárias. Resultados repetidos não são tratados como novas palavras; uma palavra isolada não procura ocorrências distantes no roteiro. A retomada de uma pausa por silêncio preserva o segmento reconhecido. Voltar por gesto, teclado ou controle pausa a leitura antes de reposicionar.
- O estado de salvamento do roteiro ficou legível e acessível por `role=status`, sem animação repetitiva nem deslocamento do texto.
- `/health` informa disponibilidade sem expor fornecedores, modelos, voz ou identificador do projeto de autenticação. Os indicadores necessários ao app foram preservados.
- A exclusão de conta passa a incluir os originais e exportações do armazenamento nativo. Novas exportações e arquivos temporários recebem identificação da conta. Cópias antigas só são atribuídas por prova de conteúdo, considerando também outras contas e convidados. Arquivos ambíguos são preservados e apresentados para decisão explícita. Falha nativa mantém referências no banco para permitir nova tentativa. A limpeza não alcança arquivos exportados para fora do app.

## Evidências

- 544 testes em 64 arquivos passaram; tipos, build web, verificações de dependências e busca de segredos passaram. Lint tem apenas o aviso já existente de Fast Refresh no harness de gravação.
- CI do código final: [execução 49368737931](https://github.com/Alexandrecostagg/alvoprompter/actions/runs/49368737931), concluída com sucesso. Jobs de qualidade e compilação iOS aprovados. O segundo preparou o Capacitor e compilou o app completo para o SDK iOS Simulator, com Xcode 26.2 e assinatura desativada; também executou os 13 testes Swift de isolamento. Isso não produz um IPA assinado nem substitui o teste de microfone/câmera em um iPhone físico.
- 13 verificações Swift de isolamento passaram no Mac usando apenas arquivos temporários criados pelo próprio teste: conta A, conta B, convidado, cópias antigas idênticas, tamanho igual com conteúdo diferente, arquivos temporários, link externo e exclusão concorrente com gravação/exportação.
- O serviço Swift de reconhecimento compilou no SDK macOS; a integração UIKit/Capacitor passou na compilação iOS do CI. O comportamento real de reconhecimento e captura no aparelho ainda não foi validado nesta rodada.
- No navegador, uma gravação sintética de 28,5666 s confirmou avanço por fala, pausa no silêncio, ausência de salto por resultado repetido, pausa manual e tratamento de permissão negada com a gravação ainda ativa. O resultado abriu com `readyState=4`, duração finita e sem erro de mídia. O teste não utilizou câmera, microfone ou vídeo pessoal.
- A política pública descreve o processamento de reconhecimento de fala pelo sistema/navegador e a preferência local quando disponível.

## Publicação

- Web: [build 5c4fa131](https://5c4fa131.alvoprompter.pages.dev), publicada no projeto de produção `alvoprompter`.
- O domínio `app.alvoprompter.com.br` foi conferido por HTTP e corresponde ao bundle final `/assets/index-Bj26vev_.js` da build local testada.
- API: versão `19f11923-3a7f-404c-b15e-724d413d0176`, identificador público `1.6.8-voice-20261214`. `/health` conferido após a publicação, sem os detalhes internos removidos.
- Privacidade: versão `79edf5db-6800-409f-b1d4-4fbc29ae3e53`, texto conferido após publicação.
- iPhone: versão 1.6.8 (34) preparada no código, ainda sem instalação física ou envio ao TestFlight nesta rodada. A versão 1.6.7 (33) continua sendo a entrega nativa anterior.

## Pendências concretas

1. Reinstalar o Xcode e confirmar a instalação com a senha de administrador no próprio Mac. A tentativa pela App Store CLI exigiu essa autenticação; não foi concluída automaticamente. A automação de interface da loja também não respondeu. O disco tem aproximadamente 4–5 GiB livres e nenhum volume externo utilizável montado. Nenhum arquivo pessoal ou projeto foi removido.
2. Validar no iPhone uma tomada nova de pelo menos dois minutos, voz e câmera simultâneas, pausa/retomada, retorno ao trecho anterior, silêncio e interrupção do app. Conferir todos os frames e a duração do áudio do arquivo original. Só depois arquivar e enviar o build 34 ao TestFlight. Os testes físicos do build 33 são evidência histórica, não validação deste build.
3. Google Play Billing permanece desativado: faltam `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` e `BILLING_ENCRYPTION_KEY`, além da confirmação de produtos/permissões na loja e da migração correspondente. A conta técnica do Firebase não foi reaproveitada para conceder acesso à cobrança. Nenhum segredo, permissão ou pagamento real foi criado.
4. A jornada de compra, restauração, cancelamento e expiração em dispositivos e ambientes de teste ainda precisa de evidência específica. Não há aprovação geral de lançamento ou declaração de confiabilidade de 100%.

Os testes de limpeza executaram somente dados descartáveis. Nenhuma conta real foi excluída. O registro `.security/verification.json` permanece pendente: esta revisão não certifica todos os controles da baseline.
