# DEMO — Store Potential Check (etkinlik günü)

Telefondan sunum için kısa rehber. Adres: `https://dropship.<alt-alan-adın>.workers.dev`

## 30 saniyelik sunum

**TR:**
> "2026'da gümrük kuralları değişti: AB'de 150 € muafiyeti bitti, ABD'de her küçük koli gümrük ödüyor. Çoğu dropshipper hangi pazarda gerçekten para kazandığını bilmiyor. Bu uygulamaya mağaza adresini ya da Shopify ürün dosyanı veriyorsun; bir dakika içinde ABD, AB ve Birleşik Krallık için KDV, gümrük, ödeme ücreti ve iadeler sonrası ne kaldığını, müşteri başına en fazla ne kadar reklam harcayabileceğini, reklamda reddedilebilecek ifadeleri ve eksik AB ürün güvenliği bilgisini gösteriyor. Rakamların hepsi tahmindir ve varsayımlar ekranda açıkça yazar; kendi maliyetini girince sonuç anında değişir."

**EN:**
> "Customs rules changed in 2026: the EU's €150 exemption is gone and every small US parcel pays duty. Most dropshippers don't know in which market they really make money. Give this app your store URL or your Shopify product file, and in about a minute it shows what is left after VAT, duty, payment fees and refunds in the US, EU and UK, the most you can spend on ads per customer, ad claims that may be rejected and missing EU product-safety info. Every number is an estimate and the assumptions are on screen; enter your real cost and the result changes at once."

## Etkinlikten önce (bir gün önce)
1. **Erişim kodu:** Uygulamayı aç ve kodu bir kez gir. Telefon kodu hatırlar.
2. **Yapay zekâ:** `/api/llm/test` sayfasında **Ana sağlayıcıyı test et** → yeşil "Geçerli JSON" satırını gör.
3. **Mağaza seçimi:** Sunumda kullanacağın 2 mağazayı seç ve bir kez tam rapor al. Biri yedek olsun. Okunamayan ya da hata veren mağazayı kullanma.
4. **PDF'leri kaydet** (internet çökerse bunlar kullanılacak):
   - **Örnek rapor:** Ana sayfada **Örnek raporu gör** → **Yazdır / PDF** → paylaş menüsü → **Dosyalar'a kaydet** (Android: **PDF olarak kaydet**).
   - **Gerçek rapor:** Seçtiğin mağazanın raporunu aynı şekilde hem **Basit** hem **Uzman** görünümde kaydet.
   - **Ekran görüntüleri:** Pazar sonuçları, en önemli sorunlar ve ilan riskleri kartlarının ekran görüntülerini de al.
5. **Kullanım sınırı:** Bir rapor yaklaşık 5 kullanım hakkı harcar (15 ürünlük bir mağaza için). Günlük sınır cihaz başına 40'tır. Prova için Cloudflare'de `LIMIT_PER_IP_PER_DAY` değerini (Text türünde) 100 yapabilirsin. Sayaçlar 03:00'te (Türkiye saati) sıfırlanır.
6. **Ekran yansıtma:** Telefonun ekranını salondaki ekrana yansıtmayı dene. Yazı tipi büyük; dikey kullanım en iyisi.

## Tıklama sırası (sahnede, yaklaşık 3 dakika)
1. **Örnek raporla başla:** Ana sayfa → **Örnek raporu gör**. Bu sayfa internete ve yapay zekâya bağlı değildir.
   - Üstteki **"Yalnızca tahmindir"** kutusunu göster: "Gerçek ürün maliyetini bilmiyoruz, her şey bu varsayımlara dayanıyor."
   - **Pazar bazında sonuç:** üç trafik ışığı, reklam sonrası marj ve müşteri başı en fazla reklam maliyeti.
   - **En önemli sorunlar** → **İlan riskleri:** riskli ifade ve yerine önerilen daha güvenli ifade.
   - **Uzman**'a dokun: tüm ürünler tablosu, gümrük kategorileri, ⚠ "varsayımlar bu ürüne uymuyor olabilir" notu. Ardından **Rapor dışı bırakılan ürünler** kartı (hediye kartı).
2. **Canlı mağaza:** **← Ana sayfa** → önceden denediğin mağaza adresini yaz → **Mağazayı analiz et**.
   - Adımlar tek tek ✔ olurken anlat: "Önce ürünleri okuyor, sonra marjı hesaplıyor, sonra yapay zekâ ilanları 5'erli gruplar halinde inceliyor."
   - Sonuç gelince **markup kaydırıcısını** 2,5×'ten 4×'e çek ve trafik ışıklarının değiştiğini göster.
3. **EN**'e dokun: aynı rapor İngilizce.
4. **Kapanış:** "Rakamlar tahmin; ama hangi pazarın seni batırdığını bir dakikada görüyorsun."

Bir mağaza okunamazsa (bot koruması vb.): "Bazı mağazalar otomatik okumayı engelliyor; o zaman Shopify'dan ürün dosyasını dışa aktarıp yüklüyorsun" de, yedek mağazaya geç ya da **CSV** kutusundan önceden telefona kaydettiğin bir CSV'yi yükle.

## İnternet veya servisler çökerse
| Durum | Ne yapılır | Ne denir |
|---|---|---|
| **Wi-Fi gitti** | Telefonun mobil verisine geç ya da başka bir telefondan **hotspot** aç. | "Bir saniye, mobil veriye geçiyorum." |
| **Hiç internet yok** | **Dosyalar** uygulamasından kaydettiğin PDF'leri aç: önce örnek rapor, sonra gerçek mağaza raporu. Ekran görüntüleri de yedek. Açık olan örnek rapor sekmesi yenilenmezse çalışmaya devam edebilir ama buna güvenme; PDF esas yedek. | "Canlı bağlantı yok; aynı uygulamanın dün aldığım raporunu gösteriyorum, ekran birebir aynı." |
| **Yapay zekâ yanıt vermiyor** (429/503) | Hiçbir şey yapma: rapor yine çıkar, "En önemli sorunlar" kurallarla yazılır, gümrük kategorileri "genel mal" sayılır. Raporda HTTP kodu görünür. | "Ücretsiz yapay zekâ kotası şu an dolu; marj hesabı yapay zekâya bağlı değil, o yüzden rakamlar yine geliyor." |
| **Mağaza okunamıyor** | Yedek mağazaya ya da CSV yüklemeye geç. | "Bu mağaza otomatik okumayı engelliyor; işte bu yüzden CSV seçeneği var." |
| **Günlük sınır doldu** | Örnek rapora ve PDF'lere geç. | "Ücretsiz sürümde günlük kullanım sınırı var." |

## Gizlilik sorulursa
- Uygulama yalnızca mağazanın **herkese açık** sayfalarını okur. Şifre, sipariş ya da müşteri verisi görmez.
- Mağaza verisi saklanmaz. Yapay zekâ cevapları en fazla 24 saat Cloudflare önbelleğinde kalabilir.
- Kullanım sayacı IP adresini değil, IP'nin tek yönlü özetini (hash) günlük olarak tutar.
- Yapay zekâya ürün başlığı, türü, markası, etiketleri ve açıklaması gider; özet için yalnızca hesaplanmış pazar rakamları gider. Ürün fiyatları ve müşteri bilgisi gitmez. Yapay zekâ hiçbir hesap yapmaz; rakamları hesaplama motoru üretir.
- Uygulama erişim koduyla korunur. Örnek rapor sayfası koda ihtiyaç duymaz, çünkü uydurma bir mağazayı gösterir.
- "Hukuki, vergi veya gümrük tavsiyesi değildir": gümrük ve KDV değerleri düşük güvenle işaretlidir ve kaynakları raporda listelenir.
