"""
app/db/repositories/field_mappings.py
=======================================
Async repository for the ``field_mappings`` and ``value_mappings`` tables.

Provides CRUD for :class:`~app.db.models.FieldMapping` records and a
``get_with_values`` query that eagerly loads child
:class:`~app.db.models.ValueMapping` rows via a join.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import selectinload
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import FieldMapping, FieldType, SyncDirection, ValueMapping
from app.utils.logger import get_logger

logger = get_logger(__name__)


class FieldMappingRepository:
    """Data-access operations for :class:`~app.db.models.FieldMapping` records."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # Reads
    # ------------------------------------------------------------------

    async def get_by_project(
        self,
        project_pair_id: int,
        *,
        enabled_only: bool = False,
    ) -> list[FieldMapping]:
        """Return all field mappings for a project pair."""
        stmt = (
            select(FieldMapping)
            .where(FieldMapping.project_pair_id == project_pair_id)
            .options(selectinload(FieldMapping.value_mappings))
        )
        if enabled_only:
            stmt = stmt.where(FieldMapping.enabled.is_(True))
        stmt = stmt.order_by(FieldMapping.id.asc())
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def get_by_id(self, field_mapping_id: int) -> FieldMapping | None:
        """Fetch a single FieldMapping by primary key, or ``None``."""
        stmt = (
            select(FieldMapping)
            .where(FieldMapping.id == field_mapping_id)
            .options(selectinload(FieldMapping.value_mappings))
        )
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_with_values(
        self,
        field_mapping_id: int,
    ) -> FieldMapping | None:
        """Fetch a FieldMapping with its ValueMappings eagerly loaded.

        Uses ``selectinload`` to avoid a Cartesian-product join while still
        loading all child rows in a single extra query.

        Parameters
        ----------
        field_mapping_id:
            Primary key of the FieldMapping to fetch.

        Returns
        -------
        FieldMapping | None
            The record with ``.value_mappings`` populated, or ``None``.
        """
        stmt = (
            select(FieldMapping)
            .where(FieldMapping.id == field_mapping_id)
            .options(selectinload(FieldMapping.value_mappings))
        )
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_project_with_values(
        self,
        project_pair_id: int,
        *,
        enabled_only: bool = True,
    ) -> list[FieldMapping]:
        """Return field mappings for a project, with value_mappings eagerly loaded.

        This is the primary query used by the sync engine when building
        transformation pipelines.
        """
        stmt = (
            select(FieldMapping)
            .where(FieldMapping.project_pair_id == project_pair_id)
            .options(selectinload(FieldMapping.value_mappings))
            .order_by(FieldMapping.id.asc())
        )
        if enabled_only:
            stmt = stmt.where(FieldMapping.enabled.is_(True))
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    # ------------------------------------------------------------------
    # Writes
    # ------------------------------------------------------------------

    async def create(
        self,
        *,
        project_pair_id: int,
        field_id: str,
        label: str,
        ones_field: str | None = None,
        ones_field_uuid: str | None = None,
        jira_field: str | None = None,
        jira_field_id: str | None = None,
        field_type: str = FieldType.TEXT.value,
        direction: str = SyncDirection.BOTH.value,
        enabled: bool = True,
        options: dict[str, Any] | None = None,
    ) -> FieldMapping:
        """Insert a new FieldMapping record.

        Returns
        -------
        FieldMapping
            The newly flushed (not yet committed) record.
        """
        mapping = FieldMapping(
            project_pair_id=project_pair_id,
            field_id=field_id,
            label=label,
            ones_field=ones_field,
            ones_field_uuid=ones_field_uuid,
            jira_field=jira_field,
            jira_field_id=jira_field_id,
            field_type=field_type,
            direction=direction,
            enabled=enabled,
            options=options or {},
        )
        self._session.add(mapping)
        await self._session.flush()
        logger.info(
            "field_mapping_created",
            id=mapping.id,
            project_pair_id=project_pair_id,
            field_id=field_id,
        )
        loaded = await self.get_with_values(mapping.id)
        return loaded or mapping

    async def update(
        self,
        mapping_or_id: FieldMapping | int,
        *,
        label: str | None = None,
        ones_field: str | None = None,
        ones_field_uuid: str | None = None,
        jira_field: str | None = None,
        jira_field_id: str | None = None,
        field_type: str | None = None,
        direction: str | None = None,
        enabled: bool | None = None,
        options: dict[str, Any] | None = None,
    ) -> FieldMapping | None:
        """Partially update a FieldMapping."""
        if isinstance(mapping_or_id, int):
            mapping = await self.get_by_id(mapping_or_id)
            if not mapping:
                return None
        else:
            mapping = mapping_or_id

        if label is not None:
            mapping.label = label
        if ones_field is not None:
            mapping.ones_field = ones_field
        if ones_field_uuid is not None:
            mapping.ones_field_uuid = ones_field_uuid
        if jira_field is not None:
            mapping.jira_field = jira_field
        if jira_field_id is not None:
            mapping.jira_field_id = jira_field_id
        if field_type is not None:
            mapping.field_type = field_type
        if direction is not None:
            mapping.direction = direction
        if enabled is not None:
            mapping.enabled = enabled
        if options is not None:
            mapping.options = options
        self._session.add(mapping)
        await self._session.flush()
        logger.info("field_mapping_updated", id=mapping.id)
        return mapping

    async def delete(self, mapping_or_id: FieldMapping | int) -> bool:
        """Delete a FieldMapping (cascades to ValueMappings)."""
        if isinstance(mapping_or_id, int):
            mapping = await self.get_by_id(mapping_or_id)
            if not mapping:
                return False
        else:
            mapping = mapping_or_id
        await self._session.delete(mapping)
        await self._session.flush()
        logger.info("field_mapping_deleted", id=mapping.id, field_id=mapping.field_id)
        return True

    # ------------------------------------------------------------------
    # Value mapping helpers
    # ------------------------------------------------------------------

    async def upsert_value_mapping(
        self,
        field_mapping: FieldMapping,
        ones_value: str,
        jira_value: str,
    ) -> ValueMapping:
        """Insert or update a ValueMapping for the given field.

        If a ValueMapping with ``ones_value`` already exists for the
        ``field_mapping``, its ``jira_value`` is updated in-place.

        Returns
        -------
        ValueMapping
            The created or updated record (not yet committed).
        """
        stmt = (
            select(ValueMapping)
            .where(
                ValueMapping.field_mapping_id == field_mapping.id,
                ValueMapping.ones_value == ones_value,
            )
        )
        result = await self._session.execute(stmt)
        vm = result.scalar_one_or_none()

        if vm is None:
            vm = ValueMapping(
                field_mapping_id=field_mapping.id,
                ones_value=ones_value,
                jira_value=jira_value,
            )
            self._session.add(vm)
            await self._session.flush()
            logger.info(
                "value_mapping_created",
                field_mapping_id=field_mapping.id,
                ones_value=ones_value,
                jira_value=jira_value,
            )
        else:
            vm.jira_value = jira_value
            self._session.add(vm)
            await self._session.flush()
            logger.info(
                "value_mapping_updated",
                id=vm.id,
                field_mapping_id=field_mapping.id,
            )
        return vm

    async def add_value_mapping(
        self,
        field_mapping_id: int,
        ones_value: str,
        jira_value: str,
    ) -> ValueMapping:
        """Helper to create or update a value mapping by field mapping ID."""
        fm = await self.get_by_id(field_mapping_id)
        if not fm:
            raise ValueError(f"Field mapping {field_mapping_id} not found")
        return await self.upsert_value_mapping(fm, ones_value, jira_value)

    async def delete_value_mapping(self, value_mapping_or_id: ValueMapping | int) -> bool:
        """Delete a specific ValueMapping."""
        if isinstance(value_mapping_or_id, int):
            stmt = select(ValueMapping).where(ValueMapping.id == value_mapping_or_id)
            res = await self._session.execute(stmt)
            vm = res.scalar_one_or_none()
            if not vm:
                return False
        else:
            vm = value_mapping_or_id
        await self._session.delete(vm)
        await self._session.flush()
        logger.info("value_mapping_deleted", id=vm.id)
        return True
