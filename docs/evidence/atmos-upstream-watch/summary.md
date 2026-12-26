# Atmos Upstream Watch — kalıcı özet

Son çalışma: 26.12.2026 21:40:07 (2026-12-26T18:40:07.158Z)
Durum: Tamam

## Upstream desktop
- Depo: samsaraserenade/atmos-desktop (https://github.com/samsaraserenade/atmos-desktop.git)
- Son commit: ca41a73 An app whose only icon is a large one shows it
- Son değişiklik: Upstream desktop güncellendi: 1 yeni commit (ca41a73 An app whose only icon is a large one shows it)
- Son commitler:
  - ca41a73 An app whose only icon is a large one shows it

## Origin desktop senkronizasyonu
- Depo: emoculan/atmos-desktop (https://github.com/emoculan/atmos-desktop.git)
- Durum: synced
- Ayrıntı: origin/desktop senkron edildi: 9b01793 -> ca41a73 (fast-forward)
- Doğrulandı: evet (26.12.2026 21:40:03)
- Kural: yalnız doğru depo + fast-forward; başka dal/checkout değiştirilmez.

## Atmos Files sürümü
- desktop-latest/index.json: 2.0.26
- Baseline sürüm: 2.0.26
- Son tetiklenen sürüm: 2.0.26
- Tetikleyici durumu: baseline
- Güncelleme servisi: atmos-files-update.service (yalnız baseline sonrası yeni sürümde başlatılır)

## Yerel atmos-files çatışma kontrolü
- Geliştirme dalı: origin/feat/atmos-files @ ed3d1e2 (fallback; origin/atmos-files henüz yok)
- Tercih sırası: origin/atmos-files → origin/feat/atmos-files
- Upstream: desktop @ ca41a73
- Sonuç: ÇATIŞMA (6 dosya)
  - core/system/files/cleanup.js
  - core/system/files/files-app.js
  - core/system/files/files-panel.js
  - core/system/files/host/files-open.test.cjs
  - core/system/files/preview.js
  - core/system/files/viewer.js
- Kontrol zamanı: 26.12.2026 21:40:05
- Yöntem: git merge-tree --write-tree --name-only (bare önbellek; checkout yazılmaz)
- Kendi kendine merge edilmez; çatışma yalnız bildirilir.

## PR'lar (emoculan/atmos-desktop)
| PR | Başlık | Durum | Merge | CI | Güncelleme |
|---|---|---|---|---|---|
| #7 | feat(files): add standalone Atmos Files runner and desktop integration | closed | hayır | none | 26.12.2026 05:28:22 |
| #6 | feat(files): unlock and mount BitLocker volumes | closed | hayır | none | 26.12.2026 05:28:20 |
| #5 | feat(files): add Turkish localization | closed | hayır | none | 26.12.2026 05:28:17 |
| #4 | feat(files): open images with the desktop default viewer | closed | hayır | none | 26.12.2026 05:28:15 |
| #3 | feat(files): add Open Terminal Here to folder menu | closed | hayır | none | 26.12.2026 05:28:13 |
| #2 | feat(files): open AppImage packages with registered installers | closed | hayır | none | 26.12.2026 05:28:11 |
| #1 | fix(files): parse gio output in C locale | closed | hayır | none | 26.12.2026 05:28:09 |

## Son olaylar
- 26.12.2026 21:40:07 — origin/desktop senkron edildi: 9b01793 -> ca41a73 (fast-forward)
- 26.12.2026 21:40:07 — Upstream desktop güncellendi: 1 yeni commit (ca41a73 An app whose only icon is a large one shows it)

## Bu çalışmadaki hatalar / uyarılar
- Yok.

## Dosyalar
- Özet: $HOME/.local/share/atmos-upstream-watch/summary.md
- Log: $HOME/.local/share/atmos-upstream-watch/watch.log
- Durum: $HOME/.local/share/atmos-upstream-watch/state.json
- Bare önbellek: $HOME/.local/share/atmos-upstream-watch/repo.git
