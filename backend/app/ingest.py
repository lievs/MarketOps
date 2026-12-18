from uuid import uuid4

from .db import timestamp
from .store import get, put

PRODUCT_FIELDS = ("price", "stock", "main_image_url", "content_hash")
CAMPAIGN_FIELDS = ("bid", "status")


async def audit(db, cabinet, action, entity_type, entity_id, before, after, *,
                source="user", outcome="applied", sku=None, key=None, occurred_at=None):
    identifier = key or str(uuid4())
    now = occurred_at or timestamp()
    return await put(db, cabinet, "audit", identifier, {
        "id": identifier, "cabinet_id": cabinet.id, "action": action, "source": source, "outcome": outcome,
        "entity_type": entity_type, "entity_id": entity_id, "occurred_at": now, "sku": sku,
        "snapshot_before": before, "snapshot_after": after,
    }, day=now[:10], subject=entity_id)


async def ingest(db, cabinet, batch, source="marketplace_sync"):
    counts = {}
    for kind, items, key_field, tracked in (
        ("product", batch.products, "sku", PRODUCT_FIELDS),
        ("campaign", batch.campaigns, "id", CAMPAIGN_FIELDS),
    ):
        counts[kind] = len(items)
        for item in items:
            payload = item.model_dump(mode="json")
            key = payload[key_field]
            existing = await get(db, cabinet, kind, key)
            if existing:
                previous = existing.payload
                for field in tracked:
                    if field not in item.model_fields_set:
                        continue
                    if previous.get(field) != payload.get(field):
                        await audit(db, cabinet, f"{field}_changed", kind, key, {field: previous.get(field)},
                                    {field: payload.get(field)}, source=source, outcome="observed", sku=payload.get("sku"))
                payload = previous | {field: payload[field] for field in item.model_fields_set}
                if kind == "campaign" and payload["name"] == f"Кампания {key}":
                    payload["name"] = previous.get("name") or payload["name"]
            elif kind == "campaign":
                payload |= {"mode": "manual", "dry_run": True, "version": 1}
            await put(db, cabinet, kind, key, payload, subject=payload.get("sku") or key,
                      category=payload.get("category") or "")
    for item in batch.daily:
        await put(db, cabinet, "daily", f"{item.date}:{item.sku}", item.model_dump(mode="json"),
                  day=str(item.date), subject=item.sku, category=item.category)
    for item in batch.ad_facts:
        if not await get(db, cabinet, "campaign", item.campaign_id):
            raise ValueError(f"Кампания {item.campaign_id} отсутствует в кабинете")
        await put(db, cabinet, "ad_fact", f"{item.date}:{item.campaign_id}:{item.hour}", item.model_dump(mode="json"),
                  day=str(item.date), subject=item.campaign_id)
    return counts | {"daily": len(batch.daily), "ad_facts": len(batch.ad_facts)}
