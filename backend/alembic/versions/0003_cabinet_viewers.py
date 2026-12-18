"""Grant registered users read access to individual cabinets."""

from alembic import op
import sqlalchemy as sa

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cabinet_viewers",
        sa.Column("cabinet_id", sa.String(36), sa.ForeignKey("cabinets.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    )
    op.create_index("ix_cabinet_viewers_user_id", "cabinet_viewers", ["user_id"])


def downgrade():
    op.drop_table("cabinet_viewers")
