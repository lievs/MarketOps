"""Allow the complete scrypt salt and digest."""

from alembic import op
import sqlalchemy as sa

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("users") as batch:
        batch.alter_column("password", existing_type=sa.String(160), type_=sa.String(192))


def downgrade():
    raise RuntimeError("The previous schema cannot store existing password hashes.")
