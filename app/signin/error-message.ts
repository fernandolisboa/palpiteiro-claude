/**
 * Mensagem em português pro código de erro do login. Os códigos vêm das nossas actions
 * (`InvalidEmail`, `RateLimited`) ou do Auth.js (`AccessDenied`, `Verification`, `OAuth…`,
 * `Configuration`); o que não é conhecido cai na mensagem genérica, nunca no código cru.
 */
export function signInErrorMessage(error: string | undefined): string | null {
  if (!error) return null;
  switch (error) {
    case "AccessDenied":
      return "Não foi possível entrar com este e-mail. Se o problema persistir, fale com o admin.";
    case "RateLimited":
      return "Muitos pedidos de link. Aguarde alguns minutos e tente de novo.";
    case "InvalidEmail":
      return "Informe um e-mail válido.";
    case "Verification":
      return "Este link já foi usado ou venceu. Peça um novo.";
    case "OAuthCallbackError":
      return "O login com o Google não foi concluído. Tente de novo.";
    default:
      return "Não foi possível entrar agora. Tente de novo em instantes.";
  }
}
