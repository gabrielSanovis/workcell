/** Mensagens do adaptador do provedor de agente. */
export const en = {
  'provider.claudeCode.windowsOnly':
    'the generated hooks and status line call powershell.exe (Windows PowerShell), which only exists on Windows: on this system Claude Code does not run them, tracker writes go through without a station, inspection or stamp, and the US$ limit does not apply. For now the factory only runs on Windows (elsewhere: issue #48).',
} as const satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'provider.claudeCode.windowsOnly':
    'os hooks e a linha de status gerados chamam o powershell.exe (Windows PowerShell), que só existe no Windows: neste sistema o Claude Code não os roda, as escritas no tracker passam sem estação, inspeção nem carimbo e o limite de US$ não vale. Por enquanto a fábrica só roda no Windows (fora dele: issue #48).',
};
