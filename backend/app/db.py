import os
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import Boolean, ForeignKey, Index, Integer, JSON, String, Text, event
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

ROOT = Path(__file__).resolve().parents[2]
DATA = Path(os.getenv("MARKETOPS_DATA", ROOT / ".data"))
DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite+aiosqlite:///{DATA / 'marketops.db'}")
engine = create_async_engine(DATABASE_URL)
Session = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), unique=True)
    password: Mapped[str] = mapped_column(String(192))


class Login(Base):
    __tablename__ = "sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    expires: Mapped[int] = mapped_column(Integer)


class Cabinet(Base):
    __tablename__ = "cabinets"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    marketplace: Mapped[str] = mapped_column(String(16))
    demo: Mapped[bool] = mapped_column(Boolean, default=False)
    timezone: Mapped[str] = mapped_column(String(64), default="Europe/Moscow")
    interval: Mapped[int] = mapped_column(Integer, default=30)
    digest_time: Mapped[str] = mapped_column(String(5), default="09:00")
    credentials: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(24), default="ready")
    last_sync_at: Mapped[str | None] = mapped_column(String(32))
    sync_error: Mapped[str | None] = mapped_column(String(120))


class CabinetViewer(Base):
    __tablename__ = "cabinet_viewers"
    cabinet_id: Mapped[str] = mapped_column(ForeignKey("cabinets.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)


class Record(Base):
    __tablename__ = "cabinet_records"
    __table_args__ = (
        Index("ix_cabinet_records_date", "cabinet_id", "kind", "day", "subject"),
        Index("ix_cabinet_records_category", "cabinet_id", "kind", "category", "day"),
    )
    cabinet_id: Mapped[str] = mapped_column(ForeignKey("cabinets.id", ondelete="CASCADE"), primary_key=True)
    kind: Mapped[str] = mapped_column(String(24), primary_key=True)
    key: Mapped[str] = mapped_column(String(180), primary_key=True)
    day: Mapped[str] = mapped_column(String(10), default="")
    subject: Mapped[str] = mapped_column(String(160), default="")
    category: Mapped[str] = mapped_column(String(100), default="")
    payload: Mapped[dict] = mapped_column(JSON)


if DATABASE_URL.startswith("sqlite"):
    @event.listens_for(engine.sync_engine, "connect")
    def configure_sqlite(connection, _):
        cursor = connection.cursor()
        cursor.execute("PRAGMA foreign_keys = ON")
        cursor.execute("PRAGMA busy_timeout = 5000")
        cursor.close()


def timestamp():
    return datetime.now(UTC).isoformat(timespec="seconds")


async def initialize():
    if engine.dialect.name == "sqlite":
        async with engine.connect() as connection:
            # Readers can keep using the previously committed snapshot during finance imports.
            await connection.exec_driver_sql("PRAGMA journal_mode = WAL")
            await connection.commit()
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
