/** Yatay Woontegra yazı tipi: yeşil "w", mavi "oontegra" (eski masaüstü arayüz). */
export function WoontegraWordmark({ large }: { large?: boolean }) {
  return (
    <span className={large ? "woontegra-mark woontegra-mark--lg" : "woontegra-mark"}>
      <span className="woontegra-mark-w">w</span>
      <span className="woontegra-mark-rest">oontegra</span>
    </span>
  );
}
