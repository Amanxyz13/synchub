"""
app/db/models.py
================
SQLAlchemy 2.0 ORM models for the ONES ↔ Jira sync service.

All models use the modern ``DeclarativeBase`` + ``mapped_column`` API.
JSONB columns are used for flexible data (field options, field hashes, etc.)
and require PostgreSQL ≥ 12.

Enum types are defined as Python ``enum.Enum`` subclasses and stored as
VARCHAR(32) in the database to remain human-readable and migration-friendly.

Relationships are declared with ``relationship()`` for ORM convenience but
are intentionally kept lazy (``lazy="select"``) to avoid N+1 surprises in
async contexts — callers must use ``selectinload`` / ``joinedload`` explicitly.
"""

from __future__ import annotations

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    mapped_column,
    relationship,
)


# ---------------------------------------------------------------------------
# Base class
# ---------------------------------------------------------------------------

class Base(DeclarativeBase):
    """Shared declarative base for all ORM models."""

    # Use PostgreSQL UUID type by default for id columns
    type_annotation_map: dict[Any, Any] = {}


# ---------------------------------------------------------------------------
# Enum definitions
# ---------------------------------------------------------------------------

class SyncDirection(str, enum.Enum):
    """Which direction a project pair or field mapping should sync."""

    BOTH = "both"
    ONES_TO_JIRA = "ones_to_jira"
    JIRA_TO_ONES = "jira_to_ones"


class FieldType(str, enum.Enum):
    """Logical field-type categories understood by the sync engine."""

    TEXT = "text"
    RICH_TEXT = "rich_text"
    STATUS = "status"
    SELECT = "select"
    MULTISELECT = "multiselect"
    USER = "user"
    DATE = "date"
    NUMBER = "number"
    ATTACHMENT = "attachment"
    COMMENT = "comment"


class SyncStatus(str, enum.Enum):
    """Terminal status of a single sync attempt."""

    SUCCESS = "success"
    PENDING = "pending"
    FAILED = "failed"
    SKIPPED = "skipped"
    DLQ = "dlq"


class EventSource(str, enum.Enum):
    """Which system originated a sync event."""

    ONES = "ones"
    JIRA = "jira"
    POLL = "poll"

class PlatformType(str, enum.Enum):
    """The type of platform for a connection."""

    ONES = "ones"
    JIRA = "jira"


# ---------------------------------------------------------------------------
# Timestamp mixin
# ---------------------------------------------------------------------------

class TimestampMixin:
    """Adds ``created_at`` and ``updated_at`` columns to any model."""

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


# ---------------------------------------------------------------------------
# ProjectPair
# ---------------------------------------------------------------------------

class ProjectPair(TimestampMixin, Base):
    """Maps a Side-A project (ONES or Jira) to a Side-B project (Jira or ONES) and stores sync direction + state."""

    __tablename__ = "project_pairs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_platform: Mapped[str] = mapped_column(String(16), nullable=False, default="ones")
    target_platform: Mapped[str] = mapped_column(String(16), nullable=False, default="jira")
    ones_project_uuid: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    ones_project_name: Mapped[str] = mapped_column(String(256), nullable=False)
    ones_issue_type: Mapped[str | None] = mapped_column(String(64), nullable=True)
    
    ones_connection_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("connections.id", ondelete="SET NULL"), nullable=True, index=True
    )

    jira_project_key: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    jira_issue_type: Mapped[str | None] = mapped_column(String(64), nullable=True)
    
    jira_connection_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("connections.id", ondelete="SET NULL"), nullable=True, index=True
    )

    direction: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=SyncDirection.BOTH.value,
    )
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sync_ticket_creation: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    # Relationships
    field_mappings: Mapped[list[FieldMapping]] = relationship(
        "FieldMapping",
        back_populates="project_pair",
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    
    ones_connection: Mapped[Connection | None] = relationship(
        "Connection", foreign_keys=[ones_connection_id], lazy="select"
    )
    jira_connection: Mapped[Connection | None] = relationship(
        "Connection", foreign_keys=[jira_connection_id], lazy="select"
    )

    def __repr__(self) -> str:
        return f"<ProjectPair ones={self.ones_project_uuid!r} jira={self.jira_project_key!r}>"


# ---------------------------------------------------------------------------
# FieldMapping
# ---------------------------------------------------------------------------

class FieldMapping(TimestampMixin, Base):
    """Defines how one field in ONES maps to one field in Jira."""

    __tablename__ = "field_mappings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_pair_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("project_pairs.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    # Stable identifier used in the mapping YAML (e.g. "priority", "assignee")
    field_id: Mapped[str] = mapped_column(String(128), nullable=False)
    label: Mapped[str] = mapped_column(String(256), nullable=False)

    # ONES side
    ones_field: Mapped[str | None] = mapped_column(String(128), nullable=True)
    ones_field_uuid: Mapped[str | None] = mapped_column(String(64), nullable=True)

    # Jira side
    jira_field: Mapped[str | None] = mapped_column(String(128), nullable=True)
    jira_field_id: Mapped[str | None] = mapped_column(String(64), nullable=True)

    field_type: Mapped[str] = mapped_column(String(32), nullable=False, default=FieldType.TEXT.value)
    direction: Mapped[str] = mapped_column(
        String(32), nullable=False, default=SyncDirection.BOTH.value
    )
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    # Arbitrary extra options (e.g. transformation hints, format strings)
    options: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)

    # Relationships
    project_pair: Mapped[ProjectPair] = relationship("ProjectPair", back_populates="field_mappings")
    value_mappings: Mapped[list[ValueMapping]] = relationship(
        "ValueMapping",
        back_populates="field_mapping",
        cascade="all, delete-orphan",
        lazy="selectin",
    )

    def __repr__(self) -> str:
        return f"<FieldMapping id={self.id} field_id={self.field_id!r}>"


# ---------------------------------------------------------------------------
# ValueMapping
# ---------------------------------------------------------------------------

class ValueMapping(Base):
    """Maps a specific enum/select value from ONES to its Jira equivalent."""

    __tablename__ = "value_mappings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    field_mapping_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("field_mappings.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    ones_value: Mapped[str] = mapped_column(String(512), nullable=False)
    jira_value: Mapped[str] = mapped_column(String(512), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    # Relationships
    field_mapping: Mapped[FieldMapping] = relationship("FieldMapping", back_populates="value_mappings")

    def __repr__(self) -> str:
        return f"<ValueMapping ones={self.ones_value!r} jira={self.jira_value!r}>"


# ---------------------------------------------------------------------------
# UserMapping
# ---------------------------------------------------------------------------

class UserMapping(TimestampMixin, Base):
    """Bi-directional mapping between a ONES user and a Jira account."""

    __tablename__ = "user_mappings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ones_uuid: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    jira_account_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    ones_connection_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("connections.id", ondelete="SET NULL"), nullable=True, index=True
    )
    jira_connection_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("connections.id", ondelete="SET NULL"), nullable=True, index=True
    )
    email: Mapped[str | None] = mapped_column(String(256), nullable=True, index=True)
    display_name: Mapped[str | None] = mapped_column(String(256), nullable=True)
    # True when this mapping was created automatically by email matching
    auto_matched: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # True after an operator has confirmed the match is correct
    verified: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    def __repr__(self) -> str:
        return f"<UserMapping ones={self.ones_uuid!r} jira={self.jira_account_id!r}>"


# ---------------------------------------------------------------------------
# TwinLink
# ---------------------------------------------------------------------------

class TwinLink(TimestampMixin, Base):
    """Links a ONES work item to its counterpart Jira issue (or epic / sub-task)."""

    __tablename__ = "twin_links"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_pair_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("project_pairs.id", ondelete="SET NULL"), nullable=True, index=True
    )
    ones_connection_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("connections.id", ondelete="SET NULL"), nullable=True, index=True
    )
    jira_connection_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("connections.id", ondelete="SET NULL"), nullable=True, index=True
    )

    # ONES side
    ones_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    ones_type: Mapped[str] = mapped_column(String(64), nullable=False)  # e.g. "task", "bug"
    ones_project_uuid: Mapped[str] = mapped_column(String(64), nullable=False, index=True)

    # Jira side
    jira_key: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    jira_project_key: Mapped[str] = mapped_column(String(32), nullable=False, index=True)

    direction: Mapped[str] = mapped_column(
        String(32), nullable=False, default=SyncDirection.BOTH.value
    )

    # JSON snapshot of the last-synced field values, used for change detection
    field_hash: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Relationships
    comments: Mapped[list[CommentLink]] = relationship(
        "CommentLink",
        back_populates="twin_link",
        cascade="all, delete-orphan",
        lazy="select",
    )
    attachments: Mapped[list[AttachmentLink]] = relationship(
        "AttachmentLink",
        back_populates="twin_link",
        cascade="all, delete-orphan",
        lazy="select",
    )

    def __repr__(self) -> str:
        return f"<TwinLink ones={self.ones_id!r} jira={self.jira_key!r}>"


# ---------------------------------------------------------------------------
# CommentLink
# ---------------------------------------------------------------------------

class CommentLink(Base):
    """Tracks which ONES comment corresponds to which Jira comment."""

    __tablename__ = "comment_links"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    twin_link_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("twin_links.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    ones_comment_uuid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    jira_comment_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    source: Mapped[str] = mapped_column(String(16), nullable=False)  # EventSource.value
    # MD5 / sha256 hash of the rendered comment body for change detection
    content_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    twin_link: Mapped[TwinLink] = relationship("TwinLink", back_populates="comments")

    def __repr__(self) -> str:
        return (
            f"<CommentLink ones={self.ones_comment_uuid!r} jira={self.jira_comment_id!r}>"
        )


# ---------------------------------------------------------------------------
# AttachmentLink
# ---------------------------------------------------------------------------

class AttachmentLink(Base):
    """Tracks which ONES attachment corresponds to which Jira attachment."""

    __tablename__ = "attachment_links"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    twin_link_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("twin_links.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    ones_attachment_uuid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    jira_attachment_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    filename: Mapped[str] = mapped_column(String(512), nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False)  # EventSource.value
    size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    twin_link: Mapped[TwinLink] = relationship("TwinLink", back_populates="attachments")

    def __repr__(self) -> str:
        return f"<AttachmentLink filename={self.filename!r}>"


# ---------------------------------------------------------------------------
# SyncLog
# ---------------------------------------------------------------------------

class SyncLog(Base):
    """Immutable audit record for every sync event processed by the engine."""

    __tablename__ = "sync_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)

    # Unique identifier for the source event (Pub/Sub message ID, webhook ID, …)
    event_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        nullable=False,
        unique=True,
        index=True,
        default=uuid.uuid4,
    )

    source: Mapped[str] = mapped_column(String(16), nullable=False)  # EventSource.value

    # Source-system identifiers (one or both may be present depending on direction)
    ones_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    jira_key: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)

    event_type: Mapped[str] = mapped_column(String(128), nullable=False)
    summary: Mapped[str | None] = mapped_column(String(512), nullable=True)
    payload: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)

    # Field-level outcomes
    fields_synced: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)
    fields_skipped: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)
    fields_ignored: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)

    status: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)

    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
        index=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    def __repr__(self) -> str:
        return f"<SyncLog event_id={self.event_id} status={self.status!r}>"


# ---------------------------------------------------------------------------
# DeadLetterQueue
# ---------------------------------------------------------------------------

class DeadLetterQueue(Base):
    """Holds events that could not be processed after all retries are exhausted."""

    __tablename__ = "dead_letter_queue"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    event_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False, index=True, default=uuid.uuid4
    )
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    failure_reason: Mapped[str | None] = mapped_column(String(256), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    retry_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    resolved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    resolved_by: Mapped[str | None] = mapped_column(String(256), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    def __repr__(self) -> str:
        return f"<DeadLetterQueue event_id={self.event_id} resolved={self.resolved}>"


# ---------------------------------------------------------------------------
# PollState
# ---------------------------------------------------------------------------

class PollState(Base):
    """Stores the cursor / watermark for each project's polling loop."""

    __tablename__ = "poll_states"
    __table_args__ = (
        UniqueConstraint("source", "connection_id", "project_id", name="uq_poll_states_source_conn_project"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)

    # e.g. "ones" or "jira"
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    connection_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("connections.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # ONES project UUID or Jira project key
    project_id: Mapped[str] = mapped_column(String(64), nullable=False)

    last_polled_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_event_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    def __repr__(self) -> str:
        return f"<PollState source={self.source!r} project={self.project_id!r}>"


# ---------------------------------------------------------------------------
# Connection
# ---------------------------------------------------------------------------

class Connection(TimestampMixin, Base):
    """Stores connection credentials for ONES and Jira instances."""

    __tablename__ = "connections"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    platform: Mapped[str] = mapped_column(String(16), nullable=False)  # PlatformType.value
    
    base_url: Mapped[str] = mapped_column(String(256), nullable=False)
    # email for Jira, user_id for ONES
    username: Mapped[str | None] = mapped_column(String(256), nullable=True)
    # api_token for Jira, auth_token for ONES
    api_token: Mapped[str] = mapped_column(String(512), nullable=False)
    # used by ONES
    team_uuid: Mapped[str | None] = mapped_column(String(64), nullable=True)

    def __repr__(self) -> str:
        return f"<Connection id={self.id} name={self.name!r} platform={self.platform!r}>"
