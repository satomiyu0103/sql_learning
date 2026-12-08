/**
 * サンプルアプリ — テンプレの命名・コメント見本。
 * 処理の大枠: ページ読み込み後にステータス文言を表示する。
 */

/**
 * ステータス文言を画面に表示する。
 * 受け取る: 表示する文字列
 * 返す: なし（副作用: DOM の textContent を更新）
 *
 * 処理の流れ:
 * 1. DOM 要素を取得
 * 2. 要素が無ければ終了
 * 3. textContent で安全に表示
 */
function renderStatusMessage(statusText) {
  const statusMessageElement = document.getElementById("status-message");
  // 表示先の DOM 要素が無いときは何もせず終了する
  if (!statusMessageElement) {
    return;
  }
  statusMessageElement.textContent = statusText;
}

/**
 * サンプル用の JSON 文字列をパースして結果を表示する（見本）。
 * 受け取る: JSON 形式の文字列
 * 返す: なし
 */
function renderSampleJsonPreview(rawJsonText) {
  let parsedPreviewJson = null;
  // JSON テキストをオブジェクトに変換する
  // ・成功 → parsedPreviewJson に代入して続行
  // ・失敗 → ユーザーに再読み込みを促す
  try {
    parsedPreviewJson = JSON.parse(rawJsonText);
  } catch (parseError) {
    console.error("JSON の読み込みに失敗しました", parseError);
    renderStatusMessage("データの読み込みに失敗しました。ページを再読み込みしてください。");
    return;
  }
  const previewKeys = Object.keys(parsedPreviewJson);
  // 各キー名を連結してプレビュー文言を作る（見本用の簡易表示）
  const previewKeyListText = previewKeys.join(", ");
  renderStatusMessage(`JSON keys: ${previewKeyListText}`);
}

document.addEventListener("DOMContentLoaded", () => {
  renderStatusMessage("Replace this page with your app.");
  renderSampleJsonPreview('{"status":"ok","message":"sample"}');
});
