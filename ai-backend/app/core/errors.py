"""
Error handling middleware and utilities.

This module provides centralized error handling, custom exceptions,
and error response formatting for consistent API behavior.
"""

import logging
from typing import Dict, Any, Optional
from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.encoders import jsonable_encoder
import math
from fastapi.responses import JSONResponse
from datetime import datetime

logger = logging.getLogger(__name__)


class WorkspaceException(Exception):
    """Base exception class for WorkSpace AI Backend."""
    
    def __init__(
        self,
        message: str,
        error_code: str = "WORKSPACE_ERROR",
        status_code: int = 500,
        details: Optional[Dict[str, Any]] = None
    ):
        self.message = message
        self.error_code = error_code
        self.status_code = status_code
        self.details = details or {}
        super().__init__(self.message)


class ValidationError(WorkspaceException):
    """Raised when input validation fails."""
    
    def __init__(self, message: str, details: Optional[Dict[str, Any]] = None):
        super().__init__(
            message=message,
            error_code="VALIDATION_ERROR",
            status_code=400,
            details=details
        )


class AuthenticationError(WorkspaceException):
    """Raised when authentication fails."""
    
    def __init__(self, message: str = "Authentication failed"):
        super().__init__(
            message=message,
            error_code="AUTHENTICATION_ERROR",
            status_code=401
        )


class AuthorizationError(WorkspaceException):
    """Raised when user lacks permission."""
    
    def __init__(self, message: str = "Access denied"):
        super().__init__(
            message=message,
            error_code="AUTHORIZATION_ERROR",
            status_code=403
        )


class NotFoundError(WorkspaceException):
    """Raised when requested resource is not found."""
    
    def __init__(self, message: str = "Resource not found"):
        super().__init__(
            message=message,
            error_code="NOT_FOUND_ERROR",
            status_code=404
        )


class DatabaseError(WorkspaceException):
    """Raised when database operation fails."""
    
    def __init__(self, message: str = "Database operation failed"):
        super().__init__(
            message=message,
            error_code="DATABASE_ERROR",
            status_code=500
        )


class AIServiceError(WorkspaceException):
    """Raised when AI service operation fails."""
    
    def __init__(self, message: str = "AI service error"):
        super().__init__(
            message=message,
            error_code="AI_SERVICE_ERROR",
            status_code=500
        )


async def workspace_exception_handler(request: Request, exc: WorkspaceException):
    """
    Handle custom WorkspaceException instances.
    
    Args:
        request: FastAPI request object
        exc: WorkspaceException instance
        
    Returns:
        JSONResponse: Formatted error response
    """
    logger.error(f"🚨 WorkspaceException: {exc.error_code} - {exc.message}")
    
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "success": False,
            "error": exc.message,
            "error_code": exc.error_code,
            "details": exc.details,
            "timestamp": datetime.utcnow().isoformat() + "Z"
        }
    )


async def general_exception_handler(request: Request, exc: Exception):
    """
    Handle unexpected exceptions.
    
    Args:
        request: FastAPI request object
        exc: Unexpected exception
        
    Returns:
        JSONResponse: Generic error response
    """
    logger.error(f"❌ Unexpected error: {type(exc).__name__} - {str(exc)}", exc_info=True)

    # Ensure CORS headers are present even on 500s. Starlette's outermost
    # ServerErrorMiddleware would otherwise bypass CORSMiddleware, causing
    # browsers to report 'No Access-Control-Allow-Origin' on error responses.
    headers = {}
    try:
        from app.core.config import get_settings
        origin = request.headers.get("origin")
        settings = get_settings()
        allowed = getattr(settings, "allowed_origins", []) or []
        if origin and (origin in allowed or "*" in allowed):
            headers["Access-Control-Allow-Origin"] = origin
            headers["Access-Control-Allow-Credentials"] = "true"
            headers["Vary"] = "Origin"
    except Exception:
        pass

    return JSONResponse(
        status_code=500,
        content={
            "success": False,
            "error": "Internal server error",
            "error_code": "INTERNAL_ERROR",
            "timestamp": datetime.utcnow().isoformat() + "Z"
        },
        headers=headers
    )




def _sanitize_for_json(obj):
    """Recursively replace non-finite floats (NaN/Infinity) so JSON serialization can't fail."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_for_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_for_json(v) for v in obj]
    return obj


async def request_validation_exception_handler(request: Request, exc: RequestValidationError):
    """422 with JSON-safe body (NaN/Infinity in `input` must not break serialization)."""
    try:
        raw_errors = exc.errors()
    except Exception:
        raw_errors = [{"type": "value_error", "loc": [], "msg": "Invalid request", "input": None}]
    content = {
        "success": False,
        "error": "Validation error",
        "detail": _sanitize_for_json(jsonable_encoder(raw_errors)),
        "timestamp": datetime.utcnow().isoformat() + "Z",
    }
    return JSONResponse(status_code=422, content=_sanitize_for_json(content))


def setup_error_handlers(app):
    """
    Register error handlers with FastAPI application.
    
    Args:
        app: FastAPI application instance
    """
    app.add_exception_handler(WorkspaceException, workspace_exception_handler)
    app.add_exception_handler(RequestValidationError, request_validation_exception_handler)
    app.add_exception_handler(Exception, general_exception_handler)
    
    logger.info("🛡️ Error handlers registered")
