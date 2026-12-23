# Изолированный стенд D01

Стенд — это каталог с копией снимка и манифестом. Он не является runtime:
ничего не пишется в `var/cache`, в R2, в MSK и в указатель поколения.

## Правила этапа 2

- **SHA до копирования.** `stage-snapshot.mjs` отказывается переносить файл,
  если SHA-256 не равен ожидаемому (`a1ddfe97…` для контрольного снимка).
- **Указатель не трогаем.** CityFirst остаётся единственным протоколом поколений;
  стенд не создаёт ни нового указателя, ни новой схемы generation.
- **Нагрузку на MSK не запускаем.** Все прогоны — только на стенде
  (локальная машина или изолированный контейнер).
- **`pointerProven: false`** в манифесте остаётся до тех пор, пока владелец не
  подтвердит, что именно это поколение отдаёт production. Числа со стенда
  считаются архивными, пока флаг не снят.

## Порядок

```bash
# 1. Перенести снимок на стенд (SHA проверяется до копирования)
node experiments/dto-d01/stand/stage-snapshot.mjs /path/to/public-catalog-dto.json \
  --stand experiments/dto-d01/stand/generation \
  --expect a1ddfe97057c551e0876d3ff758a88e713ba46603ab53396eb0bdccef46c4685

# 2. Замеры только по стенду
SNAP=experiments/dto-d01/stand/generation/public-catalog-dto.json
node --expose-gc experiments/dto-d01/bench-baseline.mjs "$SNAP" --label stand --out experiments/dto-d01/out/baseline-stand.json
node --expose-gc experiments/dto-d01/bench-projection.mjs "$SNAP" --out experiments/dto-d01/out/projection-stand.json
node experiments/dto-d01/bench-load.mjs "$SNAP" --clients 1,4,8,16 --seconds 10 --out experiments/dto-d01/out/load-stand.json
node --test experiments/dto-d01/parity.test.mjs
```

## Чего стенд не доказывает

- Соответствие снимка активному serving pointer (нужен ответ владельца).
- Паритет с реальным R2 на самом снимке: `parity.test.mjs` работает на фикстуре,
  а паритет с реальным кодом R2 проверяется тестом
  `apps/backend/src/dto-d01-oracle.test.ts` (там же Lite-агрегат —
  `dto-d01-lite-aggregates.test.ts`). На стенде с настоящим снимком эти тесты
  нужно прогнать, подменив фикстуру на `stand/generation/public-catalog-dto.json`.
