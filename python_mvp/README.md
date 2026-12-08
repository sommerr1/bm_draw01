# Базис-Компоновщик (Python FastAPI + ezdxf + shapely + Konva.js)

Локальное веб-приложение для мебельных конструкторов: нарезает DXF-файлы из «Базис-Мебельщика» на отдельные эскизы и таблицы и собирает многостраничный векторный PDF.

## Быстрый запуск

```bash
python -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app:app --reload --port 8000
```

После запуска откройте `http://127.0.0.1:8000` в браузере.
