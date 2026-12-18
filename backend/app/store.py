from sqlalchemy import select

from .db import Record


async def get(db, cabinet, kind, key):
    return await db.get(Record, (cabinet.id, kind, key))


async def put(db, cabinet, kind, key, payload, *, day="", subject="", category=""):
    row = await get(db, cabinet, kind, key)
    if row is None:
        db.add(Record(cabinet_id=cabinet.id, kind=kind, key=key, day=day,
                      subject=subject, category=category, payload=payload))
    else:
        row.day = day
        row.subject = subject
        row.category = category
        row.payload = payload
    return payload


async def records(db, cabinet, kind, *, since=None, until=None, category=None, subject=None):
    query = select(Record).where(Record.cabinet_id == cabinet.id, Record.kind == kind)
    if since is not None:
        query = query.where(Record.day >= since)
    if until is not None:
        query = query.where(Record.day <= until)
    if category is not None:
        query = query.where(Record.category == category)
    if subject is not None:
        query = query.where(Record.subject == subject)
    return list((await db.scalars(query.order_by(Record.day, Record.key))).all())
