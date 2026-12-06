import type { Translations } from '../types.js';

export const en = {
  'common.back': 'Back',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.tryAgain': 'Try again',
  'common.language': 'Language',
  'common.languageSystem': 'Same as this computer ({language})',
} as const;

export const translations: Translations<typeof en> = {
  de: { 'common.back': 'Zurück', 'common.cancel': 'Abbrechen', 'common.close': 'Schließen', 'common.tryAgain': 'Nochmal versuchen', 'common.language': 'Sprache', 'common.languageSystem': 'Wie dieser Computer ({language})' },
  fr: { 'common.back': 'Retour', 'common.cancel': 'Annuler', 'common.close': 'Fermer', 'common.tryAgain': 'Réessayer', 'common.language': 'Langue', 'common.languageSystem': 'Comme cet ordinateur ({language})' },
  es: { 'common.back': 'Atrás', 'common.cancel': 'Cancelar', 'common.close': 'Cerrar', 'common.tryAgain': 'Intentar de nuevo', 'common.language': 'Idioma', 'common.languageSystem': 'Igual que este ordenador ({language})' },
  pt: { 'common.back': 'Voltar', 'common.cancel': 'Cancelar', 'common.close': 'Fechar', 'common.tryAgain': 'Tentar novamente', 'common.language': 'Idioma', 'common.languageSystem': 'Igual a este computador ({language})' },
  it: { 'common.back': 'Indietro', 'common.cancel': 'Annulla', 'common.close': 'Chiudi', 'common.tryAgain': 'Riprova', 'common.language': 'Lingua', 'common.languageSystem': 'Come questo computer ({language})' },
  tr: { 'common.back': 'Geri', 'common.cancel': 'Vazgeç', 'common.close': 'Kapat', 'common.tryAgain': 'Tekrar dene', 'common.language': 'Dil', 'common.languageSystem': 'Bu bilgisayarla aynı ({language})' },
  ru: { 'common.back': 'Назад', 'common.cancel': 'Отмена', 'common.close': 'Закрыть', 'common.tryAgain': 'Попробовать снова', 'common.language': 'Язык', 'common.languageSystem': 'Как на этом компьютере ({language})' },
  ar: { 'common.back': 'رجوع', 'common.cancel': 'إلغاء', 'common.close': 'إغلاق', 'common.tryAgain': 'حاول مرة أخرى', 'common.language': 'اللغة', 'common.languageSystem': 'مثل هذا الكمبيوتر ({language})' },
  zh: { 'common.back': '返回', 'common.cancel': '取消', 'common.close': '关闭', 'common.tryAgain': '重试', 'common.language': '语言', 'common.languageSystem': '与这台电脑相同（{language}）' },
  ja: { 'common.back': '戻る', 'common.cancel': 'キャンセル', 'common.close': '閉じる', 'common.tryAgain': 'もう一度試す', 'common.language': '言語', 'common.languageSystem': 'このコンピュータと同じ（{language}）' },
  ko: { 'common.back': '뒤로', 'common.cancel': '취소', 'common.close': '닫기', 'common.tryAgain': '다시 시도', 'common.language': '언어', 'common.languageSystem': '이 컴퓨터와 같게 ({language})' },
};
