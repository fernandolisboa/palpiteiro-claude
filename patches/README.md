# Patches de dependências

Aplicados pelo pnpm (`pnpm.patchedDependencies` no `package.json`).

## `next@15.5.29`

O React embutido no Next 15.5 (`19.2.0-canary-0bdb9206-20250818`) perde o aviso de que os
dados chegaram quando ele vem durante o render (`pingSuspendedRoot`): a transição fica
suspensa até a próxima atualização de estado. Na tela: a aposta já foi gravada e o botão
segue em "Registrando…", ou a busca de `/jogos` não mostra o resultado até o próximo toque
(#691). O patch é a mesma linha que o React 19.3 e o Next 16 já trazem.

Ao atualizar o Next: se a versão nova já tem a correção
(`__tests__/react-ping-patch.test.ts` passa sem o patch), apague o arquivo e a entrada no
`package.json`; senão, renomeie os dois pra versão nova.
