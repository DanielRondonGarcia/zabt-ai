# SPDX-License-Identifier: AGPL-3.0-only
"""Deterministic, bilingual concept expansion for the lightweight meeting feed."""

import re

from sqlalchemy import case, false, func

from app.models import Meeting


_ACCENTS = "áéíóúüÁÉÍÓÚÜ"
_PLAIN = "aeiouuaeiouu"
_FOLD = str.maketrans(_ACCENTS, _PLAIN)
_VOWELS = str.maketrans({"a": "[aáÁ]", "e": "[eéÉ]", "i": "[iíÍ]", "o": "[oóÓ]", "u": "[uúüÚÜ]"})
_STOP = set(
    "reunion reuniones de del el la los las en para sobre con y "
    "meeting meetings the of and with about".split()
)
_CONCEPTS = (
    (
        "seguridad",
        "security",
        "ciberseguridad",
        "vulnerabilidad",
        "vulnerabilidades",
        "vulnerability",
    ),
    ("incidente", "incidentes", "incident", "incidents", "incidencia", "incidencias"),
    ("presupuesto", "budget", "costos", "costes", "costs", "gastos"),
    ("pago", "pagos", "payment", "payments", "factura", "facturacion", "billing"),
    ("despliegue", "deploy", "deployment", "release", "lanzamiento"),
    ("error", "errores", "fallo", "fallos", "bug", "bugs"),
    ("acceso", "login", "autenticacion", "authentication", "access"),
    ("pendientes", "tareas", "tasks", "acciones", "actions"),
    ("cliente", "clientes", "customer", "customers", "client"),
    ("capacitacion", "formacion", "training"),
    ("plazo", "entrega", "deadline", "delivery"),
    ("soporte", "support", "asistencia"),
)
_ALIASES = {term: group for group in _CONCEPTS for term in group}


def _fold(column):
    return func.lower(func.translate(func.coalesce(column, ""), _ACCENTS, _PLAIN))


def search_meetings(statement, query: str):
    """Add filters to the already scoped query; never fetch transcripts or call a model."""
    normalized = query.strip().translate(_FOLD).lower()
    tokens = list(dict.fromkeys(re.findall(r"[^\W_]+", normalized)))
    if not tokens:
        return statement.where(false())
    terms = [token for token in tokens if token not in _STOP] or tokens
    title = _fold(Meeting.title)
    details = func.lower(
        func.coalesce(Meeting.youtube_title, "")
        + " "
        + func.coalesce(Meeting.description, "")
        + " "
        + func.coalesce(Meeting.summary_text, "")
    )
    score = case((title == normalized, 1000), else_=0)
    for term in terms:
        # Only alphanumeric tokens enter the pattern, never raw user regex.
        pattern = "|".join(_ALIASES.get(term, (term,)))
        title_hit = title.regexp_match(pattern)
        # Expand the short pattern instead of translating each full summary.
        detail_hit = details.regexp_match(pattern.translate(_VOWELS))
        statement = statement.where(title_hit | detail_hit)
        score += case((title.contains(term), 4), (title_hit, 2), else_=0)
    return statement.order_by(score.desc())
