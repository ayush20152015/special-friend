"""The Special Friend Behaviour Controller: dataset tooling, multi-task model, training and evaluation.

The controller predicts structured response-style signals (brief §5). It never writes the reply; the
application applies hard policy constraints after prediction.
"""

SCHEMA_VERSION = "v1"
